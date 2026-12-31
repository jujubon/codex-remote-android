"""Experiment grouping uses synthetic process records, never a live inventory."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "rovedock_experiment", Path(__file__).resolve().parents[1] / "windows" / "rovedock_experiment.py")
rd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rd)


def process(pid, *argv, parent=1, tick=None, cwd=None):
    return dict(pid=pid, ppid=parent, birth="boot." + str(pid if tick is None else tick), argv=list(argv), cwd=cwd)


class ExperimentGrouping(unittest.TestCase):
    def setUp(self):
        self.wrappers = {}
        parents = patch.object(rd, "_parent_pid", side_effect=lambda pid: self.wrappers.get(pid, 0))
        self.parent = parents.start()
        self.addCleanup(parents.stop)
        for name in ("_process_snapshot", "_identity", "_usage"):
            guard = patch.object(rd, name, side_effect=AssertionError("unexpected live process access"))
            guard.start()
            self.addCleanup(guard.stop)

    def groups(self, rows, attached=()):
        result = {}
        identities = {row["pid"]: row["birth"] for row in rows}
        for root, run, members, owners in rd._experiment_groups(rows, set(attached)):
            self.assertNotIn(root["pid"], result)
            self.assertEqual(run, rd._run_spec(root))
            for record in members + owners:
                self.assertEqual(set(record), {"pid", "birth"})
                self.assertEqual(record["birth"], identities[record["pid"]])
            result[root["pid"]] = (sorted(r["pid"] for r in members), sorted(r["pid"] for r in owners))
        return result

    def test_distributed_launchers_and_rank_copies_count_once(self):
        common = ("train.py", "--run-name=baseline", "--seed", "7")
        for launch in (("torchrun", "--nproc-per-node=2"), ("python3", "/venv/bin/torchrun", "--nproc_per_node", "2"),
                       ("python", "-m", "torch.distributed.run", "--standalone"),
                       ("python", "/venv/bin/accelerate", "launch", "--num_processes", "2")):
            with self.subTest(launch=launch):
                root = process(10, *launch, *common)
                self.assertEqual(rd._run_spec(root)["label"], "baseline · seed 7 · train")
                rows = [process(13, "python", "-c", "synthetic", "--multiprocessing-fork", parent=11),
                        process(12, "python", "-u", *common, "--local-rank=1", parent=10), root,
                        process(11, "python", *common, "--local-rank=0", parent=10)]
                self.assertEqual(self.groups(rows), {10: ([10, 11, 12, 13], [10, 11, 12])})

    def test_different_seeds_paths_and_output_directories_split_related_jobs(self):
        def job(pid, target="one/train.py", seed=1, output="runs/a"):
            return process(pid, "python", target, "--name", "baseline", "--seed=" + str(seed),
                           "--output-dir", output, parent=10 if pid != 10 else 1)
        rows = [job(10), job(11, seed=2), job(12, target="two/train.py"), job(13, output="runs/b")]
        self.assertEqual(self.groups(rows), {pid: ([pid], [pid]) for pid in range(10, 14)})

    def test_relative_entry_points_use_their_own_working_directory(self):
        root = Path(__file__).resolve().parent
        rows = [process(10, "python", "train.py", cwd=str(root)),
                process(11, "python", str(root / "train.py"), parent=10, cwd=str(root)),
                process(12, "python", "train.py", parent=10, cwd=str(root / "sibling"))]
        self.assertEqual(self.groups(rows), {10: ([10, 11], [10, 11]), 12: ([12], [12])})

    def test_identical_commands_under_unrelated_pids_are_independent(self):
        rows = [process(pid, "python", "-m", "examples.train", "--exp-name", "baseline") for pid in (10, 11)]
        self.assertEqual(self.groups(rows), {10: ([10], [10]), 11: ([11], [11])})

    def test_shell_bridge_is_parent_id_only_and_helpers_are_not_progress_owners(self):
        self.wrappers[11] = 10
        rows = [process(10, "python", "simulate.py"), process(12, "sumo", "-c", "sample.sumocfg", parent=11),
                process(13, "sumo-gui", "--seed=7", parent=11)]
        self.assertEqual(self.groups(rows), {10: ([10, 12, 13], [10])})
        self.parent.assert_called_once_with(11)
        self.assertEqual(self.groups([process(14, "bash", "-c", "python train.py")]), {})

    def test_registered_tree_is_suppressed_only_for_the_original_birth(self):
        root = process(10, "python", "train.py")
        rows = [root, process(11, "python", "train.py", parent=10),
                process(12, "python", "--multiprocessing-fork", parent=11)]
        self.assertEqual(self.groups(rows, [(10, root["birth"])]), {})
        self.assertEqual(self.groups(rows, [(10, "boot.8")]), {10: ([10, 11, 12], [10, 11])})

    def test_reused_parent_pid_does_not_claim_older_child(self):
        rows = [process(10, "python", "train.py", tick=100), process(11, "python", "train.py", tick=20, parent=10)]
        self.assertEqual(self.groups(rows), {10: ([10], [10]), 11: ([11], [11])})

    def test_names_in_arguments_do_not_turn_utilities_into_experiments(self):
        helpers = [("-c", "train.py"), ("-", "train.py"), ("-m", "pytest", "train.py"),
                   ("-m", "ipykernel_launcher", "--epochs", "20"), ("assistant.py", "train.py"),
                   ("explain.py", "--name", "train"), ("retrainable.py",),
                   ("scripts/lab/v3/package7.py",), ("scripts/lab/v3/export7.py",)]
        rows = [process(10 + i, "python", *args) for i, args in enumerate(helpers)]
        for row in rows:
            with self.subTest(args=row["argv"]):
                self.assertIsNone(rd._run_spec(row))
        self.assertEqual(self.groups(rows), {})

    def test_helper_workers_roll_up_but_distinct_variants_keep_their_own_name(self):
        rows = [process(10, "python", "experiments/train.py", "--arm", "alpha", "--key", "private"),
                process(11, "python", "experiments/step_worker.py", parent=10),
                process(12, "python", "experiments/train.py", "--arm", "beta", "--review", parent=10)]
        self.assertEqual(self.groups(rows), {10: ([10, 11], [10]), 12: ([12], [12])})
        self.assertEqual(rd._run_spec(rows[0])["label"], "train · alpha")
        self.assertEqual(rd._run_spec(rows[2])["label"], "train · beta · 复核")

    def test_versioned_experiment_and_positional_run_names(self):
        series = rd._run_spec(process(10, "python", "-m", "scripts.lab.v3.job7"))
        self.assertEqual(series["series"], "lab_v3")
        run = rd._run_spec(process(11, "python", "experiments/compare.py", "baseline", "alternate"))
        self.assertEqual((run["name"], run["alternate"]), ("baseline", "alternate"))
