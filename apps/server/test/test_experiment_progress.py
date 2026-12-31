"""Synthetic counters only. Never start a training process or inspect a real one."""
import importlib.util
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "experiment_helper", Path(__file__).resolve().parents[1] / "windows" / "rovedock_experiment.py")
rd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rd)


class Progress(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name).resolve()
        self.proc = {"pid": 41, "ppid": 1, "birth": "100", "argv": [
            "python", "-m", "experiments.lab8.trial", "example", "--steps", "100",
            "--token", "private"], "cwd": None}
        self.now = int(time.time())
        self.task = self.base / "experiments/lab8/trial.py"
        self.task.parent.mkdir(parents=True)
        self.task.touch()
        self.out = self.base / "experiments/lab4/runs/example"
        self.out.mkdir(parents=True)
        self.row = dict(steps=35, verified=16, phase="committed", pid=41, at=self.now)

    def put(self, filename, obj):
        (self.out / filename).write_text(json.dumps(obj), encoding="utf8")

    def measure(self):
        run = rd._run_spec(self.proc)
        project, paths = rd._run_locations(self.proc, run, {self.base: "Demo"})
        self.assertEqual(project, "Demo")
        return rd._progress(self.proc, run, paths, {41: time.time()-30}, set())[0]

    def test_module_progress_identity_and_timestamp(self):
        self.put("progress.jsonl", self.row)
        self.assertEqual(self.measure(), dict(value=35, total=100, at=self.now,
                                              unit="step", phase="committed", verified=16))
        for invalid in [dict(pid=40), dict(at=self.now-300), dict(pid=None), dict(at=self.now+3600)]:
            self.put("progress.jsonl", {**self.row, **invalid})
            self.assertIsNone(self.measure())
        self.put("progress.jsonl", self.row)
        self.put("start.json", {"origin": 47})
        self.assertIsNone(self.measure())

    def test_no_counter_from_start_only_timeout_or_other_process(self):
        self.put("start.json", {"origin": 41, "expected": 1000})
        self.assertIsNone(self.measure())
        self.put("progress.jsonl", {"steps": 0, "at": self.now})
        self.assertEqual(self.measure()["total"], 1000)
        self.assertIsNone(rd._counter({"minutes": 60, "phase": "done"}, {}, {"steps": "30"}, self.now))

    def test_partial_tail_and_newer_progress(self):
        with (self.out / "progress.jsonl").open("w", encoding="utf-8") as stream:
            stream.write("x"*80000 + "\n" + json.dumps(self.row) + '\n{"event": true}\n{"step":')
        self.assertEqual(self.measure()["value"], 35)
        self.put("progress.json", dict(step=51, steps=90, at=self.now+1, pid=41))
        self.assertEqual(self.measure()["value"], 51)
        self.assertEqual(self.measure()["total"], 90)

    def test_truncated_files_are_not_progress_and_guesses_require_pid(self):
        self.put("status.json", {"steps": 35})
        self.assertIsNone(self.measure())
        self.put("trainer_state.json", {"global_step": 1, "max_steps": 4, "log": "x"*66000, "pid": 41})
        self.assertIsNone(self.measure())
        self.assertFalse(rd._safe_path(self.base / ".." / "outside"))
        self.assertFalse(rd._safe_path(Path("runs/another")))

    def test_explicit_folder_without_pid_needs_unshared_destination(self):
        self.proc.update(argv=["python", "train.py", "--output-dir", str(self.out)])
        self.put("trainer_state.json", dict(global_step=51, max_steps=90))
        run = rd._run_spec(self.proc)
        _, paths = rd._run_locations(self.proc, run, {})
        owners = {41: self.now-30}
        self.assertEqual(rd._progress(self.proc, run, paths, owners, set())[0]["value"], 51)
        self.assertIsNone(rd._progress(self.proc, run, paths, owners, {self.out})[0])
        self.put("trainer_state.json", dict(global_step=55, max_steps=90, pid=77))
        self.assertIsNone(rd._progress(self.proc, run, paths, owners, set())[0])

    def test_series_child_and_numbered_runs(self):
        self.proc.update(argv=["python", "-u", "scripts/demo/v8/trial3.py"])
        script = self.base / self.proc["argv"][-1]
        script.parent.mkdir(parents=True)
        script.touch()
        lane = "local" if os.name == "nt" else "remote"
        self.out = self.base / "runs/demo_v8" / lane / "trial3/output/part"
        self.out.mkdir(parents=True)
        self.put("status.json", dict(pid=44, done=3, goal=9, time=time.time()))
        run = rd._run_spec(self.proc)
        _, paths = rd._run_locations(self.proc, run, {self.base: "Demo"})
        self.assertIsNone(rd._progress(self.proc, run, paths, {41: self.now-30}, set())[0])
        result = rd._progress(self.proc, run, paths, {41: self.now-30, 44: self.now-5}, set())[0]
        self.assertEqual((result["value"], result["total"]), (3, 9))
        root = self.base / "src"
        root.mkdir()
        (root/"run3.py").touch()
        self.proc.update(argv=["python", "run3.py", "case1"], cwd=str(root))
        self.out = self.base / "output/case1"
        self.out.mkdir(parents=True)
        self.put("status.json", dict(pid=41, step=4, episode=1, goal=40, time=time.time()))
        run = rd._run_spec(self.proc)
        _, paths = rd._run_locations(self.proc, run, {})
        self.assertEqual(rd._progress(self.proc, run, paths, {41: self.now-30}, set())[0]["value"], 4)

    def test_private_metadata_does_not_leave_reader(self):
        self.put("progress.jsonl", self.row)
        with patch.object(rd, "_process_snapshot", return_value=[self.proc]), \
             patch.object(rd, "_identity", return_value=("100", "T")), \
             patch.object(rd, "_win_threads", return_value={41: {"paused"}}), \
             patch.object(rd, "_usage", return_value=(30, 1, 4096)):
            result = rd._bridge(dict(op="list", discover=True, roots=[dict(path=str(self.base), name="Demo")]), self.base)
            row = result["rows"][0]
            self.assertEqual((row["kind"], row["state"], row["actions"]), ("detected", "externalPaused", []))
            self.assertEqual(row["counter"]["value"], 35)
            self.assertTrue(all(word not in json.dumps(result) for word in ("private", "pid", "argv", "cwd", "target", "birth")))
            self.assertFalse(rd._bridge(dict(op="list"), self.base)["rows"])
        with patch.object(rd, "_process_snapshot", side_effect=OSError()):
            self.assertEqual(rd._bridge(dict(op="list", discover=True), self.base)["discovery"], "unavailable")

    def test_counter_mapping(self):
        for data, unit in [({"epoch": 20, "total_epochs": 24}, "epoch"),
                           ({"episode": 4, "goal": 24}, "episode"),
                           ({"progress_percent": 0}, "percent"),
                           ({"step": 5, "epoch": 4, "epochs": 50}, "epoch")]:
            self.assertEqual(rd._counter(data, {}, {}, self.now)["unit"], unit)
        self.assertEqual(rd._counter({"steps": 12}, {}, {}, self.now)["total"], 0)
        for value in [-1, 1.1, True, "oops", 2**56]:
            self.assertIsNone(rd._counter({"step": value}, {}, {}, self.now))
