"""Cooperative experiment controls. Import this module in an explicitly opted-in
experiment. No system scheduler, credentials or training launcher is required.
The only writable targets are private session records created by this module.
"""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time

_STATES = {"running", "paused", "waiting", "completed", "failed", "ended"}
_FINAL = {"completed", "failed", "ended"}
_OPERATIONS = {"hold", "allow", "pause", "resume", "end"}
_ID = re.compile(r"[a-f0-9]{32}")
_TOKEN = re.compile(r"[a-f0-9]{64}")


def _folder():
    if os.name == "nt":
        return Path(os.environ["LOCALAPPDATA"]) / "CodexMobileRemote" / "experiments"
    return Path.home() / ".local" / "state" / "rovedock" / "experiments"


def _plain(path):
    info = path.lstat()
    return (not stat.S_ISLNK(info.st_mode) and not (getattr(info, "st_file_attributes", 0) & 1024)
            and (os.name == "nt" or info.st_uid == os.getuid()))


def _load(path):
    if not _plain(path) or not path.is_file():
        raise ValueError("untrusted record")
    with path.open("rb") as f:
        data = f.read(16385)
    if len(data) > 16384:
        raise ValueError("oversized record")
    return json.loads(data)


def _store(path, obj, replace=True):
    tmp = path.parent / (secrets.token_hex(12) + ".tmp")
    raw = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf8")
    with tmp.open("xb") as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        for attempt in range(5):
            try:
                if replace:
                    os.replace(tmp, path)
                else:
                    os.link(tmp, path)  # atomic create-only mailbox, no overwriting a concurrent request
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.025 * (attempt + 1))
    finally:
        try:
            tmp.unlink()
        except FileNotFoundError:
            pass


def _text(v, n):
    if not isinstance(v, str):
        return ""
    return re.sub(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]", " ", v).strip()[:n]


def _number(v):
    return v if type(v) is int and 0 <= v <= 2**53 - 1 else 0


def _win_birth(pid):
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = w.HANDLE
    k.OpenProcess.argtypes = (w.DWORD, w.BOOL, w.DWORD)
    k.GetProcessTimes.argtypes = (w.HANDLE,) + (ctypes.POINTER(w.FILETIME),) * 4
    k.CloseHandle.argtypes = (w.HANDLE,)
    p = k.OpenProcess(0x1000, False, pid)  # query limited information
    if not p:
        return "gone" if ctypes.get_last_error() == 87 else ""
    try:
        t = [w.FILETIME() for _ in range(4)]
        if not k.GetProcessTimes(p, *[ctypes.byref(x) for x in t]):
            return ""
        if t[1].dwLowDateTime or t[1].dwHighDateTime:
            return "gone"
        return str((t[0].dwHighDateTime << 32) | t[0].dwLowDateTime)
    finally:
        k.CloseHandle(p)


def _identity(pid):
    if not _number(pid) or pid > 0x7fffffff:
        return "", ""
    if os.name == "nt":
        return _win_birth(pid), ""
    base = Path("/proc") / str(pid)
    try:
        if base.stat().st_uid != os.getuid():
            return "", ""
        parts = (base / "stat").read_text().rsplit(")", 1)[1].split()
        if parts[0] in ("Z", "X"):
            return "gone", ""
        boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        return boot + "." + parts[19], parts[0]
    except FileNotFoundError:
        return "gone", ""
    except (IndexError, OSError, UnicodeError):
        return "", ""


def _checkpoint(path):
    if path is None:
        return "memory"
    if path.is_symlink() or not path.is_file():
        raise ValueError("checkpoint unavailable")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
        after = os.fstat(stream.fileno())
        if before.st_size <= 0 or (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise ValueError("checkpoint changed")
    return digest.hexdigest()


def _actions(s):
    if s["state"] in _FINAL:
        return []
    ops = ["allow" if s["held"] else "hold", "end"]
    if s["state"] == "running":
        ops.append("pause")
    elif s["state"] == "paused" and s.get("verified"):
        ops.append("resume")
    return ops


class ExperimentEnded(SystemExit):
    """A confirmed terminal request, observed at a boundary by the experiment."""


class Experiment:
    """The owner calls before_group before launching each group, then safe_point
    at validated boundaries. Resume always stays in the original Python process.
    """
    def __init__(self, project, label, *, folder=None):
        self.root = Path(folder) if folder is not None else _folder()
        self.run_id = secrets.token_hex(16)
        self.path = self.root / self.run_id
        self.state = dict(schema=1, id=self.run_id, project=_text(project, 42), label=_text(label, 70),
                          state="running", held=False, verified=False, current=0, total=0, group=0)
        self._last = 0.0
        self._proof = None

    def __enter__(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not _plain(self.root):
            raise ValueError("untrusted session directory")
        self.path.mkdir(mode=0o700, exist_ok=False)
        pid = os.getpid()
        birth, _ = _identity(pid)
        if not birth or birth == "gone":
            raise RuntimeError("identity unavailable")
        self.state.update(pid=pid, birth=birth, started=int(time.time()), rev=secrets.token_hex(32))
        self._publish()
        return self

    def __exit__(self, kind, error, trace):
        if self.state["state"] != "ended":
            self.state["state"] = "failed" if kind else "completed"
            self._publish(True)
        return False

    def _publish(self, advance=False):
        if advance:
            self.state["rev"] = secrets.token_hex(32)
        self.state["at"] = int(time.time())
        _store(self.path / "status.json", self.state)
        self._last = time.monotonic()

    def before_group(self, group):
        self.state.update(group=_number(group), current=0, total=0)
        self._last = 0.0
        self._poll(True, None)

    def safe_point(self, current, total, *, checkpoint=None):
        self.state.update(current=_number(current), total=_number(total))
        self._poll(False, Path(checkpoint).absolute() if checkpoint is not None else None)

    def _accept(self, c, checkpoint):
        s = self.state
        if (not isinstance(c, dict) or c.get("revision") != s["rev"] or c.get("op") not in _actions(s)
                or not _ID.fullmatch(str(c.get("receipt"))) or not 0 <= _number(c.get("expires")) - time.time() <= 601):
            return "expired"
        op = c["op"]
        if op in {"hold", "allow"}:
            s["held"] = op == "hold"
        elif op == "pause":
            try:
                self._proof = _checkpoint(checkpoint)
            except (OSError, ValueError):
                return "checkpoint_missing"
            s.update(state="paused", verified=True, checkpoint="file" if checkpoint else "memory")
            if checkpoint:
                s["checkpointAt"] = int(time.time())
        elif op == "resume":
            try:
                valid = self._proof == _checkpoint(checkpoint)
            except (OSError, ValueError):
                valid = False
            if not valid:
                return "checkpoint_changed"
            s.update(state="running", verified=False, checkpoint="")
        elif op == "end":
            s.update(state="ended", held=True, verified=False)
        return "applied"

    def _poll(self, group_boundary, checkpoint):
        s = self.state
        if os.getpid() != s["pid"] or s["state"] in _FINAL:
            raise RuntimeError("not the original experiment")
        inbox = self.path / "request.json"
        while True:
            previous = s["state"]
            consumed = inbox.exists()
            if consumed:
                try:
                    request = _load(inbox)
                    verdict = self._accept(request, checkpoint)
                    receipt = request["receipt"] if isinstance(request, dict) else ""
                except (KeyError, TypeError, ValueError):
                    receipt, verdict = "", "expired"
                s.update(receipt=receipt, result=verdict)
            if group_boundary and s["state"] not in {"paused", "ended"}:
                s["state"] = "waiting" if s["held"] else "running"
            changed = consumed or previous != s["state"]
            if changed or self._last == 0 or time.monotonic() - self._last >= 4:
                self._publish(changed)
            if consumed:
                # A reader may briefly hold the file open on Windows. A
                # duplicate request cannot be applied after the revision changes.
                try:
                    inbox.unlink()
                except (FileNotFoundError, PermissionError):
                    pass
            if s["state"] == "ended":
                raise ExperimentEnded(0)
            if s["state"] == "running":
                return
            time.sleep(0.4)


_EXPERIMENT_RUNNER = re.compile(
    r"(?:pythonw?|pypy)(?:\d+(?:\.\d+)?t?)?|torchrun|accelerate(?:-launch)?|deepspeed|mpiexec|mpirun|julia|Rscript"
    r"|sumo(?:-gui)?",
    re.IGNORECASE)


def _process_snapshot():
    """Ephemeral local inputs for grouping only. Never serialize argv or cwd."""
    if os.name == "nt":
        return _windows_candidates()
    if sys.platform.startswith("linux"):
        return _linux_candidates()
    raise OSError("process inventory unsupported")


def _parent_pid(pid):
    """Look through a wrapper without ever reading its arguments."""
    if not _number(pid) or pid > 0x7fffffff:
        return 0
    try:
        if os.name == "nt":
            return _windows_candidates(parent_of=pid)
        if sys.platform.startswith("linux"):
            fd = os.open("/proc/" + str(pid), os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
            try:
                return _linux_candidate(fd, os.getuid(), "", pid, parent_only=True) or 0
            finally:
                os.close(fd)
    except OSError:
        pass
    return 0


def _windows_candidates(parent_of=None):
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    sec = ctypes.WinDLL("advapi32")
    nt = ctypes.WinDLL("ntdll")
    shell = ctypes.WinDLL("shell32")

    class Process(ctypes.Structure):
        _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD), ("heap", ctypes.c_size_t),
                    ("module", w.DWORD), ("threads", w.DWORD), ("parent", w.DWORD), ("base", w.LONG),
                    ("flags", w.DWORD), ("exe", w.WCHAR * 260)]

    class Command(ctypes.Structure):
        _fields_ = [("length", w.USHORT), ("maximum", w.USHORT), ("buffer", w.LPVOID)]

    k.CreateToolhelp32Snapshot.restype = w.HANDLE
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = (w.HANDLE, ctypes.POINTER(Process))
    k.OpenProcess.argtypes = (w.DWORD, w.BOOL, w.DWORD)
    k.QueryFullProcessImageNameW.argtypes = (w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD))
    k.OpenProcess.restype = k.GetCurrentProcess.restype = w.HANDLE
    k.CloseHandle.argtypes = (w.HANDLE,)
    sec.OpenProcessToken.argtypes = (w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE))
    sec.GetTokenInformation.argtypes = (w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD))
    sec.EqualSid.argtypes = (w.LPVOID, w.LPVOID)
    nt.NtQueryInformationProcess.argtypes = (w.HANDLE, w.DWORD, w.LPVOID, w.ULONG, w.LPVOID)
    shell.CommandLineToArgvW.argtypes = (w.LPCWSTR, ctypes.POINTER(ctypes.c_int))
    shell.CommandLineToArgvW.restype = ctypes.POINTER(w.LPWSTR)
    k.LocalFree.argtypes = (w.LPVOID,)

    def user(handle):
        token = w.HANDLE()
        if not sec.OpenProcessToken(handle, 8, ctypes.byref(token)):  # TOKEN_QUERY
            return None
        try:
            buf = ctypes.create_string_buffer(256)  # TOKEN_USER and SID within this allocation
            size = w.DWORD()
            if sec.GetTokenInformation(token, 1, buf, len(buf), ctypes.byref(size)):
                return buf
        finally:
            k.CloseHandle(token)

    owner = user(k.GetCurrentProcess())
    if owner is None:
        raise OSError("process owner unavailable")

    def same_owner(handle):
        other = user(handle)
        return other is not None and sec.EqualSid(w.LPVOID.from_buffer(owner), w.LPVOID.from_buffer(other))

    def arguments(handle, expected):
        # A PID from the snapshot could already belong to a different executable.
        path = ctypes.create_unicode_buffer(32768)
        length = w.DWORD(len(path))
        if not k.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(length)) or (
                os.path.basename(path.value).casefold() != expected.casefold()):
            return []
        # ProcessCommandLineInformation returns a counted Unicode string into
        # our buffer. No process memory access or debugger permissions.
        buf = ctypes.create_string_buffer(65536 + ctypes.sizeof(Command))
        status = nt.NtQueryInformationProcess(handle, 60, buf, len(buf), None)
        if (status & 0xffffffff) in (0xc0000002, 0xc0000003):  # not implemented / invalid class
            raise OSError("command line query unsupported")
        cmd = Command.from_buffer(buf)
        if status or not cmd.length or not cmd.buffer or cmd.length % 2:
            return []
        start = cmd.buffer - ctypes.addressof(buf)
        if start < ctypes.sizeof(Command) or start + cmd.length > len(buf):
            return []
        line = buf[start:start + cmd.length].decode("utf-16-le", "replace")
        if "\0" in line:
            return []
        count = ctypes.c_int()
        values = shell.CommandLineToArgvW(line, ctypes.byref(count))
        if not values:
            return []
        try:
            return values[:count.value]
        finally:
            k.LocalFree(values)

    snapshot = k.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    if not snapshot or snapshot == w.HANDLE(-1).value:
        raise OSError("process snapshot unavailable")
    rows = []
    try:
        proc = Process()
        proc.size = ctypes.sizeof(proc)
        more = k.Process32FirstW(snapshot, ctypes.byref(proc))
        while more:
            candidate = (proc.pid != os.getpid() and proc.exe.lower().endswith(".exe")
                         and _EXPERIMENT_RUNNER.fullmatch(proc.exe[:-4]))
            if (proc.pid == parent_of if parent_of else candidate):
                handle = k.OpenProcess(0x1000, False, proc.pid)  # PROCESS_QUERY_LIMITED_INFORMATION
                if handle:
                    try:
                        owned = same_owner(handle)
                        if parent_of:
                            return proc.parent if owned else 0
                        args = arguments(handle, proc.exe) if owned else []
                        if args:
                            birth = _win_birth(proc.pid)
                            if birth and birth != "gone":
                                rows.append(dict(pid=proc.pid, ppid=proc.parent, birth=birth, argv=args, cwd=None))
                    finally:
                        k.CloseHandle(handle)
            more = k.Process32NextW(snapshot, ctypes.byref(proc))
        if ctypes.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise OSError("incomplete process snapshot")
    finally:
        k.CloseHandle(snapshot)
    return 0 if parent_of else rows


def _linux_candidates():
    uid = os.getuid()
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    rows = []
    with os.scandir("/proc") as processes:
        for proc in processes:
            if not proc.name.isdecimal() or int(proc.name) == os.getpid():
                continue
            try:
                # Pin /proc/<pid> before ownership checks to avoid following a recycled PID.
                fd = os.open(proc.path, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
                try:
                    row = _linux_candidate(fd, uid, boot, int(proc.name))
                    if row:
                        rows.append(row)
                finally:
                    os.close(fd)
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                continue
    return rows


def _linux_candidate(fd, uid, boot, pid, parent_only=False):
    def read(name, limit):
        with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd), "rb") as stream:
            return stream.read(limit)

    if os.fstat(fd).st_uid != uid:
        return
    if not parent_only and not _EXPERIMENT_RUNNER.fullmatch(os.path.basename(os.readlink("exe", dir_fd=fd))):
        return
    # Non-dumpable processes may have root-owned proc entries. Check the
    # actual real and effective UID as well, even for the root account.
    users = re.search(rb"^Uid:\s+(\d+)\s+(\d+)", read("status", 4096), re.M)
    if not users or int(users[1]) != uid or int(users[2]) != uid:
        return
    fields = read("stat", 4096).rsplit(b")", 1)[-1].split()
    if len(fields) < 20 or fields[0] in (b"X", b"Z") or not fields[1].isdigit() or not fields[19].isdigit():
        return
    if parent_only:
        return int(fields[1])
    raw = read("cmdline", 65537)
    if len(raw) > 65536 or not raw.endswith(b"\0"):
        return
    args = raw[:-1].decode("utf8", "replace").split("\0")
    try:
        cwd = os.readlink("cwd", dir_fd=fd)
    except OSError:
        cwd = None
    return dict(pid=pid, ppid=int(fields[1]), birth=boot + "." + fields[19].decode(), argv=args, cwd=cwd)


def _win_threads(pids):
    """Read suspension counts. No suspend, resume or termination handles."""
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    nt = ctypes.WinDLL("ntdll")
    k.CreateToolhelp32Snapshot.restype = w.HANDLE
    k.OpenThread.restype = w.HANDLE
    k.OpenThread.argtypes = (w.DWORD, w.BOOL, w.DWORD)
    k.GetProcessIdOfThread.argtypes = (w.HANDLE,)
    k.GetProcessIdOfThread.restype = w.DWORD
    k.CloseHandle.argtypes = (w.HANDLE,)
    nt.NtQueryInformationThread.argtypes = (w.HANDLE, w.DWORD, w.LPVOID, w.ULONG, w.LPVOID)

    class Entry(ctypes.Structure):
        _fields_ = [(name, w.DWORD) for name in ("size", "usage", "tid", "pid", "base", "delta", "flags")]

    k.Thread32First.argtypes = k.Thread32Next.argtypes = (w.HANDLE, ctypes.POINTER(Entry))
    snapshot = k.CreateToolhelp32Snapshot(4, 0)
    if not snapshot or snapshot == w.HANDLE(-1).value:
        return {}
    result = {}
    try:
        item = Entry()
        item.size = ctypes.sizeof(item)
        more = k.Thread32First(snapshot, ctypes.byref(item))
        while more:
            if item.pid in pids:
                state = "unknown"
                thread = k.OpenThread(0x0800, False, item.tid)
                if thread:
                    try:
                        count = w.ULONG()
                        if (k.GetProcessIdOfThread(thread) == item.pid and
                                nt.NtQueryInformationThread(thread, 35, ctypes.byref(count), 4, None) == 0):
                            state = "paused" if count.value else "active"
                    finally:
                        k.CloseHandle(thread)
                result.setdefault(item.pid, set()).add(state)
            item.size = ctypes.sizeof(item)
            more = k.Thread32Next(snapshot, ctypes.byref(item))
        if ctypes.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            return {}
    finally:
        k.CloseHandle(snapshot)
    return result


def _matches_birth(actual, expected):
    if not actual or actual == "gone":
        return False
    if actual == expected:
        return True
    if os.name == "nt" or not expected.startswith("sample:"):
        return False
    # Older read-only observations may only contain start ticks. Require
    # the same boot to span the original observation, never just a PID.
    _, timestamp, ticks = expected.split(":")
    boot = int(next(s.split()[1] for s in Path("/proc/stat").read_text().splitlines() if s.startswith("btime ")))
    return (actual.rsplit(".", 1)[-1] == ticks
            and boot + int(ticks) / os.sysconf("SC_CLK_TCK") <= int(timestamp) <= time.time())


def _win_usage(pid, birth):
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = w.HANDLE
    k.OpenProcess.argtypes = (w.DWORD, w.BOOL, w.DWORD)
    k.GetProcessTimes.argtypes = (w.HANDLE,) + (ctypes.POINTER(w.FILETIME),) * 4
    k.CloseHandle.argtypes = (w.HANDLE,)
    k.K32GetProcessMemoryInfo.argtypes = (w.HANDLE, w.LPVOID, w.DWORD)

    class Counters(ctypes.Structure):
        _fields_ = [("size", w.DWORD), ("faults", w.DWORD)] + [
            (name, ctypes.c_size_t) for name in ("peak", "working", "p1", "p2", "p3", "p4", "p5", "p6")]

    handle = k.OpenProcess(0x1000, False, pid)
    if not handle:
        return None
    try:
        times = [w.FILETIME() for _ in range(4)]
        counters = Counters()
        counters.size = ctypes.sizeof(counters)
        if not k.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
            return None
        start, end, kernel, user = [(t.dwHighDateTime << 32) | t.dwLowDateTime for t in times]
        if end or str(start) != birth or not k.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.size):
            return None
        return (max(0, int(time.time() - (start / 1e7 - 11644473600))), (kernel + user) / 1e7, counters.working)
    finally:
        k.CloseHandle(handle)


def _usage(pid, birth):
    # Read per-process counters only for a previously matched identity. Discard
    # missing samples rather than claiming a partial sum is the entire group.
    try:
        if os.name == "nt":
            return _win_usage(pid, birth)
        fields = (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()
        if fields[0] in ("Z", "X") or _identity(pid)[0] != birth or birth.rsplit(".", 1)[-1] != fields[19]:
            return None
        hz = os.sysconf("SC_CLK_TCK")
        age = float(Path("/proc/uptime").read_text().split()[0]) - int(fields[19]) / hz
        return (max(0, int(age)), (int(fields[11]) + int(fields[12])) / hz, int(fields[21]) * os.sysconf("SC_PAGE_SIZE"))
    except (OSError, IndexError, ValueError, AttributeError, ZeroDivisionError):
        return None


def _metrics(samples):
    if not samples or not all(samples):
        return {}
    return dict(elapsed=max(row[0] for row in samples), cpu=int(sum(row[1] for row in samples)),
                resident=sum(row[2] for row in samples) // 1048576)


def _observed(groups):
    pids = {m["pid"] for g in groups for m in g["members"]}
    threads = _win_threads(pids) if os.name == "nt" and pids else {}
    rows = []
    for group in groups:
        present = paused = unknown = 0
        samples = []
        for member in group["members"]:
            pid = member["pid"]
            birth, status = _identity(pid)
            if not birth:
                unknown += 1
                continue
            if not _matches_birth(birth, member["birth"]):
                continue
            present += 1
            samples.append(_usage(pid, birth))
            if os.name == "nt":
                counts = threads.get(pid)
                if not counts or "unknown" in counts:
                    unknown += 1
                elif counts == {"paused"}:
                    paused += 1
            elif status == "T":
                paused += 1
            elif status == "t":
                unknown += 1
        state = ("unverified" if unknown else "gone" if not present else "externalPaused" if paused == present
                 else "mixed" if paused else "observed")
        rows.append(dict(id=group["id"], state=state, label=_text(group["label"], 70),
                         project=_text(group["project"], 42), current=paused, present=present,
                         total=len(group["members"]), unknown=unknown, actions=[], kind="observed",
                         **(_metrics(samples) if not unknown else {})))
    return rows


# Detection never creates an Experiment or publishes a status/command file.
# Keep paths and argv inside the host-side helper, including on remote hosts.
def _run_name(value):
    if (not isinstance(value, str) or not re.fullmatch(r"[\w][\w .+-]{0,63}", value)
            or value.endswith((".", " ")) or re.search(
                r"(?i)(?:secret|token|password|api[_-]?key|^sk[-_]|^gh[pousr]_|^github_pat_|[A-Za-z0-9]{28})", value)):
        return ""
    return value


def _run_spec(proc):
    args = proc["argv"]
    if not args or "--multiprocessing-fork" in args:
        return
    exe = Path(args[0]).stem.lower()
    if exe.startswith("sumo"):
        return
    launch = exe in ("torchrun", "accelerate", "accelerate-launch", "deepspeed", "mpiexec", "mpirun")
    module = False
    i = 1
    while i < len(args):
        arg = args[i]
        if arg in ("-c", "-", "--command", "--eval", "-e"):
            return
        if not launch and Path(arg).name.lower() in ("torchrun", "accelerate", "accelerate-launch", "deepspeed"):
            launch = True
        elif arg in ("-m", "--module"):
            i += 1
            if i >= len(args):
                return
            if args[i] not in ("torch.distributed.run", "torch.distributed.launch", "accelerate.commands.launch"):
                module = True
                break
            launch = True
        elif launch and arg.endswith((".py", ".jl", ".R")):
            break
        elif not launch and not arg.startswith("-"):
            break
        elif arg in ("-X", "-W"):
            i += 1
        i += 1
    if i >= len(args):
        return
    target = args[i]
    if module:
        if not re.fullmatch(r"\w+(?:\.\w+){0,14}", target):
            return
        script = Path(*target.split(".")).with_suffix(".py")
    else:
        script = Path(target)
        if script.suffix.lower() not in (".py", ".jl", ".r", ".pyw"):
            return
    family = _run_name(script.stem)
    if not family or family.lower() in ("pytest", "unittest", "setup", "pip", "ipykernel_launcher"):
        return
    # Helper workers contribute to their parent's resource totals but do not
    # get independent titles or step counts.
    if re.search(r"(?i)(?:^|[_-])(?:worker|resource_tracker|forkserver)$", family):
        return
    opts = {}
    trailing = args[i+1:]
    for j, flag in enumerate(trailing):
        if not flag.startswith("--"):
            continue
        key, sep, value = flag[2:].partition("=")
        if not sep and j + 1 < len(trailing) and not trailing[j+1].startswith("-"):
            value = trailing[j+1]
        if value:
            opts[key.replace("-", "_")] = value
    def first(keys):
        return next((opts[k] for k in keys if k in opts), "")
    output = first(("output_dir", "run_dir", "log_dir", "save_dir", "out_dir", "work_dir", "output", "out", "logdir"))
    name = _run_name(first(("run_name", "experiment_name", "exp_name", "trial_name", "run_id", "tag", "name", "run")))
    experiment = any(part.lower() in ("experiments", "training", "benchmarks", "trials") for part in script.parts[:-1])
    series = None
    if (len(script.parts) >= 4 and script.parts[-4].lower() == "scripts"
            and re.fullmatch(r"\w{1,32}", script.parts[-3]) and re.fullmatch(r"[a-zA-Z]\w*\d", script.parts[-2])
            and re.search(r"\d$", family)):
        series = "_".join(script.parts[-3:-1])
    if series and re.fullmatch(r"(?i)(package|pack|archive|cleanup|download|upload|export)\d+", family):
        return
    numbered = re.fullmatch(r"(?i)run\d{1,6}", family) and trailing and _run_name(trailing[0])
    if not (launch or experiment or series or numbered or
            re.search(r"(?i)(^|[-_.])(train(?:ing)?|finetune|pretrain|experiment|benchmark|eval(?:uate)?|rollout|sweep|trial|simulate|simulation|batch|tune|grid\d*)(?:$|[-_.\d])", family)
            or {"epochs", "max_steps", "total_timesteps", "max_epochs", "num_train_epochs", "total_steps",
                "num_episodes", "experiment_name", "exp_name"}.intersection(opts)
            or (output and (name or {"steps", "seed", "episodes", "trials"}.intersection(opts)))):
        return
    alternate = ""
    if not name and (experiment or numbered) and trailing:
        name = _run_name(trailing[0])
        if name and len(trailing) > 1:
            alternate = _run_name(trailing[1])
    if not name and output:
        tail = _run_name(Path(output).name)
        if tail.lower() not in ("out", "output", "outputs", "results", "runs", "logs", "checkpoints"):
            name = tail
    seed = opts.get("seed", "")
    # Display human-readable variant names, never keys, hosts or raw flags.
    variant = _run_name(first(("arm", "variant", "trial_name")))
    title = name or family
    if variant and variant != name:
        title += " · " + variant
    if "--review" in trailing:
        title += " · 复核"
    if re.fullmatch(r"[0-9]{1,10}", seed):
        title += " · seed " + seed
    if name and name != family:
        title += " · " + family
    location = Path(proc["cwd"]) / script if proc.get("cwd") else script
    return dict(label=title[:70], name=name, alternate=alternate, target=script, location=location,
                family=family, series=series, output=output, opts=opts, variant=variant, review="--review" in trailing)


def _safe_path(path):
    # No traversal, reparse points, device paths or network drives. Linux
    # parent directories need not be user-owned, but the file itself must be.
    if not path.is_absolute() or ".." in path.parts or len(path.parts) > 32 or len(str(path)) > 1024:
        return False
    if os.name == "nt":
        if not re.fullmatch(r"[a-zA-Z]:", path.drive) or ":" in str(path)[2:]:
            return False
        if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(path.anchor)) != 3:
            return False
    elif path.anchor != "/" or path.parts[1:2] in (("sys",), ("proc",), ("dev",)):
        return False
    for part in list(reversed(path.parents)) + [path]:
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 1024:
            return False
    return True


def _run_locations(proc, spec, roots):
    # No recursive search: only the invoked module, known workspace roots,
    # an explicit output directory and conventional runs/<name> directories.
    script, name = spec["target"], spec["name"]
    base = Path(proc["cwd"]) if proc["cwd"] else None
    directories = []
    if base and base.is_absolute():
        directories.append(base)
    if script.is_absolute():
        directories.append(script.parent)
    if not directories:
        exe = Path(proc["argv"][0])
        if exe.is_absolute() and exe.parent.name.lower() == "scripts" and len(exe.parents) >= 3:
            directories.append(exe.parents[2])
        directories.extend(roots)
    paths = {}
    project = ""
    output = Path(spec["output"]) if spec["output"] else None
    if output and output.is_absolute():
        paths[output] = (True, "")
    for root in dict.fromkeys(directories):
        src = script if script.is_absolute() else root / script
        try:
            if not _safe_path(src) or not src.is_file():
                continue
        except (OSError, ValueError):
            continue
        label = roots.get(root) or ("" if root == Path.home() else _run_name(
            root.parent.name if root.name.lower() == "src" else root.name))
        if not project:
            project = label
        if output and not output.is_absolute():
            paths.setdefault(root / output, (root == base, label))
        if spec["series"]:
            # Versioned script suites with an output subdirectory per run.
            # Check only this script's immediate output, with PID proof.
            lane = "local" if os.name == "nt" else "remote"
            folder = src.parents[3] / "runs" / spec["series"] / lane / spec["family"] / "output"
            try:
                if _safe_path(folder):
                    with os.scandir(folder) as entries:
                        for index, entry in enumerate(entries):
                            if index >= 32:
                                break
                            if _run_name(entry.name) and entry.is_dir(follow_symlinks=False):
                                paths[Path(entry.path)] = (False, label)
            except (OSError, ValueError):
                pass
        if name:
            # Some launchers still write results via a previous version
            # of their module. Never accept a guessed path absent PID proof.
            parents = [src.parent, root]
            if src.parent.name.lower() == "src":
                parents.append(src.parent.parent)
            version = re.fullmatch(r"([A-Za-z_]+)([1-9]\d{0,3})", src.parent.name)
            if version and src.parent != root:
                latest = int(version[2])
                parents.extend(src.parent.with_name(version[1] + str(n))
                               for n in range(latest - 1, max(0, latest - 9), -1))
            for directory in parents:
                for run in filter(None, (name, spec["alternate"])):
                    paths.setdefault(directory / "runs" / run, (False, label))
                    paths.setdefault(directory / "outputs" / run, (False, label))
                    paths.setdefault(directory / "output" / run, (False, label))
    return project, paths


def _record_tail(path, born, jsonl, accept=None):
    if not _safe_path(path) or not _plain(path):
        return
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_mtime < born - 2 or info.st_mtime > time.time() + 60:
        return
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb") as f:
        actual = os.fstat(f.fileno())
        if not stat.S_ISREG(actual.st_mode) or not os.path.samestat(info, actual):
            return
        if actual.st_size > 65536:
            if not jsonl:
                return
            f.seek(-65536, 2)
        buf = f.read(65536)
    for raw in reversed(buf.splitlines()[-16:] if jsonl else [buf]):
        try:
            item = json.loads(raw)
            if isinstance(item, dict):
                stamp = item.get("at", item.get("timestamp", item.get("time")))
                if isinstance(stamp, str):
                    from datetime import datetime
                    dt = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
                    stamp = dt.timestamp() if dt.tzinfo else None
                if type(stamp) in (int, float):
                    stamp = stamp / 1000 if stamp > 10**12 else stamp
                    if not born - 2 <= stamp <= time.time() + 60:
                        return
                else:
                    stamp = info.st_mtime
                if accept is not None and not accept(item):
                    continue
                return item, int(stamp)
        except (UnicodeError, ValueError, OverflowError, RecursionError):
            if not jsonl:
                return


_COUNTERS = (
    ("step", ("global_step", "step", "steps", "timesteps_total", "num_timesteps", "timesteps"),
     ("max_steps", "total_steps", "num_steps", "total_timesteps", "steps")),
    ("epoch", ("epoch", "current_epoch", "epochs_done"), ("total_epochs", "max_epochs", "epochs", "num_train_epochs")),
    ("episode", ("episode", "episodes", "episodes_done"), ("num_episodes", "total_episodes", "episodes")),
    ("round", ("round", "iteration", "iterations"), ("total_rounds", "rounds", "max_iterations", "iterations")),
    ("batch", ("batch", "batch_idx"), ("total_batches", "num_batches")),
    ("trial", ("trial", "trials_done"), ("total_trials", "n_trials", "trials")),
    ("task", ("done", "completed", "current"), ("goal", "total", "target")),
)


def _counter(data, start, opts, at):
    def number(value):
        if isinstance(value, str) and re.fullmatch(r"[0-9]{1,15}", value):
            return int(value)
        return value if type(value) is int and value == _number(value) else None
    params = start.get("args") if isinstance(start.get("args"), dict) else {}
    fallback = None
    for unit, keys, totals in _COUNTERS:
        value = next((number(data[k]) for k in keys if number(data.get(k)) is not None), None)
        if value is None:
            continue
        expected = start.get("expected") if unit == "step" and "origin" in start else None
        total = next((number(data[k]) for k in totals if k not in keys and number(data.get(k))), None)
        if unit == "step" and "step" in data and "steps" in data:
            total = total or number(data["steps"])
        total = total or number(expected) or number(data.get("total")) or number(data.get("goal")) or next(
            (number(src[k]) for src in (params, opts) for k in totals if number(src.get(k))), 0)
        result = dict(unit=unit, value=value, total=total if total >= value else 0, at=at)
        if unit == "step" and number(data.get("verified")) is not None and number(data["verified"]) <= value:
            result["verified"] = number(data["verified"])
        phase = data.get("phase", data.get("stage"))
        if phase in ("collect", "committed", "post_check", "drain", "combine", "train", "eval"):
            result["phase"] = phase
        if result["total"]:
            return result
        fallback = fallback or result
    if fallback:
        return fallback
    pct = number(data.get("progress_percent", data.get("percent")))
    if pct is not None and pct <= 100:
        return dict(unit="percent", value=pct, total=100, at=at)


def _progress(proc, spec, paths, owners, shared):
    # A reused run directory cannot lend old results to a different PID.
    born = owners[proc["pid"]]
    matches = []
    for directory, (explicit, project) in paths.items():
        try:
            if not _safe_path(directory):
                continue
        except (OSError, ValueError):
            continue
        try:
            start = (_record_tail(directory / "start.json", born, False) or ({},))[0]
        except (OSError, ValueError):
            start = {}
        origin = start.get("origin", start.get("pid"))
        if origin is not None and (type(origin) is not int or origin not in owners):
            continue
        newest = None
        for filename in ("progress.jsonl", "progress.json", "trainer_state.json", "metrics.jsonl", "status.json"):
            try:
                entry = _record_tail(directory / filename, born, filename.endswith(".jsonl"),
                                     lambda d: _counter(d, start, spec["opts"], 1) is not None)
            except (OSError, ValueError):
                continue
            if not entry:
                continue
            data, at = entry
            pid = data.get("pid", origin)
            if pid is None:
                if not explicit or directory in shared or "pid" in data:
                    continue
            elif type(pid) is not int or pid not in owners or at < owners[pid] - 2:
                continue
            counter = _counter(data, start, spec["opts"], at)
            if counter and (newest is None or at > newest["at"]):
                newest = counter
        if newest:
            matches.append((newest, project, directory.name))
    if len(matches) == 1:
        return matches[0]
    return None, "", ""


def _experiment_groups(processes, attached):
    # A launcher and its worker copies should count once. An independent
    # run with the same name remains distinct, even on the same machine.
    by_pid = {p["pid"]: p for p in processes}
    specs = {p["pid"]: spec for p in processes if (spec := _run_spec(p))}
    known = {p["pid"] for p in processes if (p["pid"], p["birth"]) in attached}
    parents = {}
    groups = {}
    for p in processes:
        leader = None
        cursor = p
        seen = set()
        while cursor and cursor["pid"] not in seen and len(seen) < 32:
            pid = cursor["pid"]
            seen.add(pid)
            if pid in known:
                leader = None
                break
            if pid in specs:
                if leader is not None:
                    inner, outer = specs[leader], specs[pid]
                    if (any(inner[k] != outer[k] for k in ("location", "name", "alternate", "output", "variant", "review")) or
                            inner["opts"].get("seed") != outer["opts"].get("seed")):
                        break
                leader = pid
            parent = cursor["ppid"]
            if parent not in by_pid and parent > 1 and leader is None and len(parents) < 64:
                # Some workers have a single shell wrapper between them and
                # the parent. Query only its parent PID, never shell text.
                if parent not in parents:
                    parents[parent] = _parent_pid(parent)
                parent = parents[parent]
            cursor = by_pid.get(parent)
            if cursor and int(cursor["birth"].rsplit(".", 1)[-1]) > int(p["birth"].rsplit(".", 1)[-1]):
                break
        if leader is not None:
            groups.setdefault(leader, []).append(dict(pid=p["pid"], birth=p["birth"]))
    return [(by_pid[leader], specs[leader], members, [m for m in members if m["pid"] in specs])
            for leader, members in sorted(groups.items())]


def _discovered(roots, attached):
    candidates = _experiment_groups(_process_snapshot(), attached)
    projects = {Path(r["path"]): _run_name(r["name"]) for r in roots}
    metadata = {}
    groups = []
    deadline = time.monotonic() + 8
    partial = len(candidates) > 150
    seen, shared = set(), set()
    for proc, spec, members, owners in candidates[:150]:
        pid, birth = proc["pid"], proc["birth"]
        key = hashlib.sha256(("detected:" + str(pid) + ":" + birth).encode()).hexdigest()[:32]
        groups.append(dict(id=key, members=members, label=spec["label"], project="自动识别"))
        project, paths = "", {}
        if time.monotonic() < deadline:
            try:
                project, paths = _run_locations(proc, spec, projects)
                shared.update(seen.intersection(paths))
                seen.update(paths)
            except (ValueError, OSError, TypeError, OverflowError):
                partial = True
        metadata[key] = (proc, spec, owners, project, paths)
    rows = []
    for row in _observed(groups):
        proc, spec, owners, project, paths = metadata[row["id"]]
        pid, birth = proc["pid"], proc["birth"]
        if row["state"] == "gone" or _identity(pid)[0] != birth:
            continue
        if time.monotonic() < deadline:
            try:
                starts = {}
                for owner in owners:
                    sample = _usage(owner["pid"], owner["birth"])
                    if sample:
                        starts[owner["pid"]] = time.time() - sample[0]
                if pid in starts:
                    counter, matched, name = _progress(proc, spec, paths, starts, shared)
                    if counter:
                        row["counter"] = counter
                        if name and name == spec["alternate"]:
                            row["label"] = (name + spec["label"][len(spec["name"]):])[:70]
                    project = matched or project
                row["project"] = project or "自动识别"
            except (ValueError, OSError, TypeError, OverflowError):
                partial = True
        else:
            partial = True
        if _identity(pid)[0] == birth:
            row.update(kind="detected", actions=[])
            for key in ("current", "total"):
                row.pop(key, None)
            rows.append(row)
    return rows, "partial" if partial else "ok"


def _session(root, now, attached=None):
    if not _plain(root) or not root.is_dir() or not _ID.fullmatch(root.name):
        raise ValueError("untrusted session")
    s = _load(root / "status.json")
    if (s["schema"] != 1 or s["id"] != root.name or s["state"] not in _STATES or
            not _TOKEN.fullmatch(s["rev"]) or type(s["held"]) is not bool):
        raise ValueError("invalid session")
    state = s["state"]
    metrics = {}
    if state not in _FINAL:
        birth, os_state = _identity(s["pid"])
        if not birth:
            state = "unverified"
        elif birth == "gone" or birth != s["birth"]:
            state = "lost"
        elif os_state in ("T", "t") or not -10 <= now - _number(s["at"]) <= 600:
            state = "stale"
        if state not in {"lost", "unverified"}:
            if attached is not None:
                attached.add((s["pid"], birth))
            metrics = _metrics([_usage(s["pid"], birth)])
    if _number(s.get("started")) and state not in {"lost", "unverified"}:
        metrics["elapsed"] = max(0, int((s["at"] if state in _FINAL else now) - s["started"]))
    actions = _actions(s) if state == s["state"] else []
    pending = None
    inbox = root / "request.json"
    try:
        request = _load(inbox)
        if state not in _FINAL | {"lost"} and request.get("revision") == s["rev"] and request.get("op") in _OPERATIONS:
            pending = request["op"] if _number(request.get("expires")) >= now else "expired"
            actions = []
    except FileNotFoundError:
        pass
    return dict(id=root.name, kind="cooperative", state=state, label=_text(s["label"], 70),
                project=_text(s["project"], 42), held=s["held"], actions=actions,
                target=s["rev"] if actions else None, pending=pending,
                receipt=s.get("receipt") if _ID.fullmatch(str(s.get("receipt"))) else None,
                result=s.get("result") if s.get("result") in ("applied", "expired", "checkpoint_missing", "checkpoint_changed") else None,
                checkpoint=s.get("checkpoint") if s.get("checkpoint") in ("file", "memory") else None,
                **metrics, **{k: _number(s.get(k)) for k in ("current", "total", "at", "started", "group", "checkpointAt")})


def _bridge(data, folder=None):
    root = Path(folder) if folder is not None else _folder()
    if root.exists() and (not _plain(root) or not root.is_dir()):
        raise ValueError("untrusted directory")
    if data.get("op") == "list":
        registered = _observed(data.get("observed", []))
        rows = []
        attached = set()
        scan = {}
        incomplete = False
        if root.exists():
            dirs = [p for p in root.iterdir() if _ID.fullmatch(p.name)]
            now = time.time()
            for path in dirs:
                try:
                    row = _session(path, now, attached)
                    rows.append(row)
                except (OSError, KeyError, TypeError, ValueError, AttributeError):
                    incomplete = True
        if data.get("discover") is True:
            try:
                detected, scan["discovery"] = _discovered(data.get("roots", []), attached)
                rows.extend(detected)
            except Exception:
                # An unsupported OS must not hide previous registrations.
                scan["discovery"] = "unavailable"
        rows.extend(registered)
        rows.sort(key=lambda r: (r["state"] in _FINAL | {"lost", "gone"},
                                 r["kind"] == "observed", r["state"] == "externalPaused", -r.get("at", 0)))
        overflow = rows[150:]
        incomplete = incomplete or any(r["state"] not in _FINAL | {"lost", "gone"} for r in overflow)
        return dict(ok=True, rows=rows[:150], incomplete=incomplete, omitted=len(overflow), **scan)
    if (data.get("op") not in _OPERATIONS or not _ID.fullmatch(str(data.get("id")))
            or not _TOKEN.fullmatch(str(data.get("target"))) or data.get("confirmed") is not True):
        return dict(ok=False, code="invalid")
    directory = root / data["id"]
    now = time.time()
    row = _session(directory, now)
    if data["target"] != row["target"] or data["op"] not in row["actions"]:
        return dict(ok=False, code="changed")
    receipt = secrets.token_hex(16)
    ttl = 45 if data["op"] in {"allow", "resume"} else 600
    command = dict(op=data["op"], receipt=receipt, revision=data["target"], expires=int(now) + ttl)
    try:
        _store(directory / "request.json", command, False)
    except FileExistsError:
        return dict(ok=False, code="busy")
    return dict(ok=True, receipt=receipt, ttl=ttl)


def bridge(payload):
    try:
        reply = _bridge(json.loads(payload))
        print(json.dumps(reply, ensure_ascii=True, allow_nan=False))
    except Exception:
        print('{"ok":false,"code":"unavailable"}')


if __name__ == "__main__" and sys.argv[1:] == ["--bridge"]:
    bridge(sys.stdin.buffer.read(524289).decode("utf8"))
