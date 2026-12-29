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


def _session(root, now):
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
        rows = _observed(data.get("observed", []))
        incomplete = False
        if root.exists():
            dirs = [p for p in root.iterdir() if _ID.fullmatch(p.name)]
            now = time.time()
            for path in dirs:
                try:
                    row = _session(path, now)
                    rows.append(row)
                except (OSError, KeyError, TypeError, ValueError, AttributeError):
                    incomplete = True
        rows.sort(key=lambda r: (r["state"] in _FINAL | {"lost", "gone"}, -r.get("at", 0)))
        overflow = rows[150:]
        incomplete = incomplete or any(r["state"] not in _FINAL | {"lost", "gone"} for r in overflow)
        return dict(ok=True, rows=rows[:150], incomplete=incomplete, omitted=len(overflow))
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
