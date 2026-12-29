"""Only synthetic counters in a private temporary directory. No training or launchers."""
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "rovedock_experiment", Path(__file__).resolve().parents[1] / "windows" / "rovedock_experiment.py")
rd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rd)


class Experiments(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.session = rd.Experiment("synthetic", "counter", folder=self.root)
        self.session.__enter__()

    def view(self):
        response = rd._bridge({"op": "list"}, self.root)
        self.assertTrue(response["ok"])
        self.assertFalse(response["incomplete"])
        self.assertNotIn(str(self.root), json.dumps(response))
        self.assertNotIn('"pid"', json.dumps(response))
        return response["rows"][0]

    def request(self, op, row=None):
        row = row or self.view()
        return rd._bridge(dict(id=row["id"], target=row["target"], op=op, confirmed=True), self.root)

    def until(self, key, value):
        stop = time.monotonic() + 4
        while time.monotonic() < stop:
            view = self.view()
            if view.get(key) == value and not view["pending"]:
                return view
            time.sleep(.02)
        self.fail("operation did not resolve")

    def test_holding_next_group_never_interrupts_current(self):
        before = self.view()
        self.assertTrue(self.request("hold")["ok"])
        self.assertFalse(self.request("hold", before)["ok"])
        self.assertEqual(self.view()["pending"], "hold")
        self.session.safe_point(2, 3)
        self.assertEqual(self.view()["state"], "running")
        self.assertTrue(self.view()["held"])
        self.assertFalse(self.request("end", before)["ok"])
        t = threading.Thread(target=self.session.before_group, args=(2,), daemon=True)
        t.start()
        self.until("state", "waiting")
        self.assertTrue(t.is_alive())
        self.assertTrue(self.request("allow")["ok"])
        t.join(3)
        self.assertFalse(t.is_alive())
        self.assertFalse(self.view()["held"])

    def test_checkpoint_change_prevents_resume_and_repeat(self):
        proof = self.root / "checkpoint.bin"
        proof.write_bytes(b"counter 8")
        self.assertTrue(self.request("pause")["ok"])
        t = threading.Thread(target=self.session.safe_point, args=(8, 10), kwargs=dict(checkpoint=proof), daemon=True)
        t.start()
        paused = self.until("state", "paused")
        self.assertEqual(paused["checkpoint"], "file")
        proof.write_bytes(b"counter 9")
        self.assertTrue(self.request("resume", paused)["ok"])
        self.assertEqual(self.until("result", "checkpoint_changed")["state"], "paused")
        self.assertTrue(t.is_alive())
        self.assertFalse(self.request("resume", paused)["ok"])
        proof.write_bytes(b"counter 8")
        self.assertTrue(self.request("resume")["ok"])
        t.join(3)
        self.assertFalse(t.is_alive())
        self.assertEqual(self.view()["state"], "running")
        self.assertFalse(self.request("resume")["ok"])

    def test_pending_request_cannot_override_terminal_state(self):
        self.assertTrue(self.request("pause")["ok"])
        self.session.__exit__(None, None, None)
        row = self.view()
        self.assertEqual((row["state"], row["pending"], row["actions"]), ("completed", None, []))

    def test_only_the_consumed_request_gets_a_matching_receipt(self):
        pending = self.request("hold")
        self.assertEqual(self.view()["pending"], "hold")
        self.assertIsNone(self.view()["receipt"])
        self.session.safe_point(3, 4)
        self.assertEqual(self.view()["receipt"], pending["receipt"])
        self.assertEqual(self.view()["result"], "applied")

    def test_pausing_mid_group_preserves_schedule_hold(self):
        self.request("hold")
        self.session.safe_point(1, 2)
        self.request("pause")
        t = threading.Thread(target=self.session.safe_point, args=(2, 2), daemon=True)
        t.start()
        paused = self.until("state", "paused")
        self.assertEqual(paused["checkpoint"], "memory")
        self.assertTrue(self.request("resume")["ok"])
        t.join(3)
        self.assertFalse(t.is_alive())
        self.assertTrue(self.view()["held"])

    def test_end_is_a_terminal_receipt_and_never_restarts(self):
        self.assertTrue(self.request("end")["ok"])
        with self.assertRaises(rd.ExperimentEnded):
            self.session.safe_point(1, 1)
        self.session.__exit__(None, None, None)
        self.assertEqual(self.view()["state"], "ended")
        self.assertFalse(self.view()["actions"])
        self.assertFalse(self.request("resume")["ok"])

    def test_expiry_and_wrong_process(self):
        self.assertTrue(self.request("pause")["ok"])
        with patch.object(rd.time, "time", return_value=time.time() + 650):
            self.session.safe_point(0, 1)
            self.assertEqual(self.view()["result"], "expired")
            self.assertEqual(self.view()["state"], "running")
        with patch.object(rd, "_identity", return_value=("another", "")):
            self.assertEqual(self.view()["state"], "lost")
            self.assertFalse(self.view()["actions"])

    def test_unreadable_and_path_selection_are_safe(self):
        self.assertFalse(rd._bridge(dict(op="hold", id="../other", target="a" * 64, confirmed=True), self.root)["ok"])
        self.assertFalse(rd._bridge(dict(op="pause", id=self.session.run_id, target=self.view()["target"]), self.root)["ok"])
        self.assertFalse(rd._bridge(dict(op="start", id=self.session.run_id, target=self.view()["target"]), self.root)["ok"])
        (self.session.path / "status.json").write_bytes(b"{")
        result = rd._bridge({"op": "list"}, self.root)
        self.assertTrue(result["incomplete"])
        self.assertFalse(result["rows"])

    def test_external_snapshots_do_not_gain_permissions(self):
        observed = [{"id": "fixed", "project": "sample", "label": "external",
                     "members": [{"pid": 55, "birth": "known"}, {"pid": 56, "birth": "gone"}]}]
        with patch.object(rd, "_identity", return_value=("known", "T")), patch.object(rd, "_win_threads", return_value={55: {"paused"}}):
            row = rd._observed(observed)[0]
            self.assertEqual((row["state"], row["present"], row["current"]), ("externalPaused", 1, 1))
            self.assertEqual(row["actions"], [])

    def test_group_resources_reject_partial_counts(self):
        self.assertEqual(rd._metrics([(15, 5.5, 1048576), (31, 6.5, 2097152)]),
                         {"elapsed": 31, "cpu": 12, "resident": 3})
        self.assertEqual(rd._metrics([None, (15, 5.5, 1048576)]), {})
        self.assertEqual(rd._metrics([]), {})
        self.assertIsNone(rd._usage(self.session.state["pid"], "wrong"))

    def test_multiple_readers_cannot_issue_two_commands(self):
        original = self.view()
        barrier = threading.Barrier(4)
        replies = []
        def race():
            barrier.wait()
            replies.append(self.request("pause", original)["ok"])
        readers = [threading.Thread(target=race) for _ in range(4)]
        for t in readers:
            t.start()
        for t in readers:
            t.join(3)
        self.assertEqual((len(replies), sum(replies)), (4, 1))
