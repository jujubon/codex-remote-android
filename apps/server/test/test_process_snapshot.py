"""Private scanner checks. Never print or compare arguments of a real job."""
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "rovedock_experiment", Path(__file__).resolve().parents[1] / "windows" / "rovedock_experiment.py")
rd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rd)


class ProcessSnapshot(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt" or sys.platform.startswith("linux"), "supported hosts")
    def test_own_child_birth_parent_and_quoting(self):
        args = [sys.executable, "-I", "-B", "-c", "import sys;sys.stdin.buffer.read()",
                "test with spaces", "中文", 'a"b', "", "c:\\example path\\"]
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL) as child:
            try:
                row = next((p for p in rd._process_snapshot() if p["pid"] == child.pid), None)
                self.assertTrue(row is not None)
                self.assertTrue(row["argv"][1:] == args[1:])
                self.assertEqual(set(row), {"pid", "ppid", "birth", "argv", "cwd"})
                self.assertEqual(row["birth"], rd._identity(child.pid)[0])
                self.assertEqual(row["ppid"], os.getpid())
                self.assertEqual(rd._parent_pid(child.pid), os.getpid())
            finally:
                child.stdin.close()
        self.assertEqual(rd._parent_pid(-1), 0)
        self.assertEqual(rd._parent_pid(True), 0)

    def test_runner_names(self):
        for name in ("python", "python3.13", "python3.13t", "PythonW", "pypy3", "torchrun", "sumo", "sumo-gui"):
            self.assertTrue(rd._EXPERIMENT_RUNNER.fullmatch(name))
        for name in ("bash", "pwsh", "cmd", "FakePython", "python.sh", "python.x", "sumo-other"):
            self.assertFalse(rd._EXPERIMENT_RUNNER.fullmatch(name))

    def _linux(self, *, uid=1000, effective=1000, runner="python3.12", state="T",
               argv=b"python3\x00demo.py\x00two words\x00", parent_only=False):
        stat = f"123 (demo ) task) {state} 57 " + "0 " * 17 + "12345 0"
        files = dict(status=f"Uid:\t1000\t{effective}\t1000\t1000\n".encode(), stat=stat.encode(), cmdline=argv)
        links = {"exe": "/usr/bin/" + runner, "cwd": "/example root"}
        self.accessed = []

        def open_at(name, flags, dir_fd):
            self.accessed.append(name)
            self.assertEqual(dir_fd, 31)
            return name

        with patch.object(rd.os, "fstat", return_value=types.SimpleNamespace(st_uid=uid)), \
                patch.object(rd.os, "O_NOFOLLOW", 0, create=True), \
                patch.object(rd.os, "open", side_effect=open_at), \
                patch.object(rd.os, "fdopen", side_effect=lambda name, mode: io.BytesIO(files[name])), \
                patch.object(rd.os, "readlink", side_effect=lambda name, dir_fd: links[name]):
            return rd._linux_candidate(31, 1000, "boot", 123, parent_only=parent_only)

    def test_linux_identity_works_for_stopped_process(self):
        self.assertEqual(self._linux(), dict(pid=123, ppid=57, birth="boot.12345",
                         argv=["python3", "demo.py", "two words"], cwd="/example root"))
        self.assertIsNone(self._linux(argv=b"a" * 65536 + b"\0"))
        self.assertIsNone(self._linux(argv=b"python\0partial"))

    def test_linux_only_reads_arguments_after_filtering(self):
        for fields in ({"uid": 999}, {"effective": 999}, {"state": "Z"}, {"runner": "bash"}):
            self.assertIsNone(self._linux(**fields))
            self.assertNotIn("cmdline", self.accessed)
        self.assertEqual(self._linux(runner="bash", parent_only=True), 57)
        self.assertNotIn("cmdline", self.accessed)
        self.assertIsNone(self._linux(parent_only=True, effective=999))
