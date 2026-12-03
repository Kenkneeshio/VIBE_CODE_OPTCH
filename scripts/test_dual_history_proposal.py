import copy
import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import torch

import dual_history_proposal as proposal
from buddy_target_prior import SCHEMA, card_digest
from dual_history_final import read, sha, write
from dual_history_rollouts import record
from history_policy import HistoryPolicy, save_policy


class ProposalGateTest(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(1)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        run = root / "runs" / "test"
        lane_dir = run / "buddy"
        lane_dir.mkdir(parents=True)
        (run / "pools").mkdir()
        decks = [{"id": f"d{i}", "cards": {"ST01-001": 4}} for i in range(6)]
        pool = {"format": "buddy", "poolHash": hashlib.sha256("\n".join(x["id"] for x in decks).encode()).hexdigest(),
                "rulesVersion": "buddy-20261203", "encoder": "opai-public-history-20261203.1", "decks": decks}
        with gzip.open(run / "pools/buddy-pool.json.gz", "wb") as f:
            f.write(json.dumps(pool).encode())
        founder = HistoryPolicy("buddy", "a" * 64)
        founder_file = lane_dir / "founder.pt"
        save_policy(founder, founder_file)
        parent = {"sha256": sha(founder_file), "path": str(founder_file), "version": "founder"}
        write(lane_dir / "champion.json", parent)
        self.prior = {"schema": SCHEMA, "founderSHA256": parent["sha256"], "cardDatabaseSHA256": card_digest(),
                      "poolHash": pool["poolHash"], "rulesVersion": pool["rulesVersion"], "encoder": pool["encoder"],
                      "bias": 4.0, "inputDimensions": [272, 256, 48]}
        self.config = root / "prior.json"
        write(self.config, self.prior)
        self.candidate = copy.deepcopy(founder)
        self.candidate.buddy_target_prior = self.prior
        self.checkpoint = root / "candidate.pt"
        save_policy(self.candidate, self.checkpoint)
        self.report = {"founderSHA256": parent["sha256"], "productionCheckpointSHA256": sha(self.checkpoint),
                       "calibration": self.prior, "completeReplayMismatches": [], "games": 48,
                       "priorSHA256": sha(proposal.ROOT / "scripts/buddy_target_prior.py")}
        write(root / "report.json", self.report)
        self.lane = SimpleNamespace(folder=lane_dir, name="buddy", pointer=parent, champ=founder,
            size=len(decks), state={"poolHash": pool["poolHash"], "rulesVersion": pool["rulesVersion"],
            "featureEncoder": pool["encoder"]}, run={"runId": "test"}, args=SimpleNamespace(storage=root),
            learner=founder, display=SimpleNamespace(update=lambda *a, **kw: None))
        self.pool = proposal.pool_info(lane_dir)
        self.parent_sha = parent["sha256"]
        self.played = []
        self.mode = "win"
        self.lane.play = self.play

    def play(self, specs, directory, candidate):
        self.assertEqual(candidate.buddy_target_prior, self.prior)
        directory.mkdir(parents=True, exist_ok=True)
        for spec in specs:
            path = directory / (spec["id"] + ".json.gz")
            if path.exists():
                continue
            if self.mode == "interrupt" and self.played:
                raise RuntimeError("Deadline")
            winner = "A" if (self.mode == "tie" or self.mode == "confirm-tie" and directory.name == "confirmation") else spec["candidateSide"]
            game = {**self.pool, **spec, "winner": winner, "moves": 1, "trace": [{"revision": 0}]}
            record(path, game)
            self.played.append((directory.name, spec["id"]))

    def stage(self):
        return proposal.stage(self.lane.folder, self.checkpoint, self.parent_sha, self.config)

    def test_frozen_candidate_two_cohorts_single_adjudication_and_dupe(self):
        spec = self.stage()
        self.assertEqual(self.stage(), spec)
        self.assertFalse(self.played)
        write(self.lane.folder / "learner.json", {"parentSha": self.parent_sha})
        result = proposal.process_staged_proposal(self.lane)
        self.assertTrue(result["promoted"])
        self.assertEqual((result["screen"]["games"], result["confirmation"]["games"], result["combined"]["wins"]), (48, 48, 96))
        self.assertEqual(read(self.lane.folder / "champion.json")["sha256"], sha(self.checkpoint))
        self.assertEqual(read(self.lane.args.storage / "champions/buddy.json"), self.lane.pointer)
        self.assertFalse((self.lane.folder / "learner.json").exists())
        self.assertIsNone(proposal.process_staged_proposal(self.lane))
        self.assertEqual(len(self.played), 96)
        schedules = proposal.schedules(spec, self.lane.run["runId"])
        self.assertFalse({g["seed"] for g in schedules["screen"]} & {g["seed"] for g in schedules["confirmation"]})

    def test_failed_screen_gets_no_second_try(self):
        self.stage()
        self.mode = "tie"
        result = proposal.process_staged_proposal(self.lane)
        self.assertEqual((result["status"], len(self.played)), ("rejected", 48))
        self.assertNotIn("confirmation", result)
        self.assertEqual(self.lane.pointer["sha256"], self.parent_sha)
        self.stage()
        self.assertIsNone(proposal.process_staged_proposal(self.lane))

    def test_confirm_has_to_win_separately_and_interruption_resumes_saved_deal(self):
        self.stage()
        self.mode = "interrupt"
        with self.assertRaisesRegex(RuntimeError, "Deadline"):
            proposal.process_staged_proposal(self.lane)
        self.assertEqual(len(self.played), 1)
        self.mode = "confirm-tie"
        result = proposal.process_staged_proposal(self.lane)
        self.assertFalse(result["promoted"])
        self.assertEqual(result["confirmation"]["score"], .5)
        self.assertLess(result["combined"]["pairedOneSidedP"], .025)
        self.assertEqual(len(set(self.played)), 96)

    def test_bad_calibration_changed_weights_and_unrelated_parent(self):
        wrong = {**self.report, "completeReplayMismatches": ["pair000-0"]}
        write(self.checkpoint.with_name("report.json"), wrong)
        with self.assertRaisesRegex(ValueError, "replay"):
            self.stage()
        with torch.no_grad():
            next(self.candidate.parameters()).add_(1)
        save_policy(self.candidate, self.checkpoint)
        write(self.checkpoint.with_name("report.json"), {**self.report, "productionCheckpointSHA256": sha(self.checkpoint)})
        with self.assertRaisesRegex(ValueError, "weights"):
            self.stage()
        with self.assertRaisesRegex(ValueError, "no longer champion"):
            proposal.stage(self.lane.folder, self.checkpoint, "b" * 64, self.config)

    def test_stale_parent_does_not_play_or_replace(self):
        self.stage()
        newcomer = {"sha256": sha(self.checkpoint), "path": str(self.checkpoint), "version": "different-event"}
        write(self.lane.folder / "champion.json", newcomer)
        result = proposal.process_staged_proposal(self.lane)
        self.assertEqual(result["status"], "superseded")
        self.assertFalse(self.played)
        self.assertEqual(read(self.lane.folder / "champion.json"), newcomer)
        self.assertFalse((self.lane.args.storage / "champions/buddy.json").exists())

    def test_pending_journal_recovers_after_local_pointer_written(self):
        spec = self.stage()
        shared = self.lane.args.storage / "champions/buddy.json"
        original = proposal.write
        def interrupted(path, value):
            if path == shared:
                raise IOError("simulated interruption at shared registry")
            original(path, value)
        with patch.object(proposal, "write", interrupted), self.assertRaisesRegex(OSError, "interruption"):
            proposal.process_staged_proposal(self.lane)
        work = self.lane.folder / "proposals" / spec["id"]
        self.assertTrue((work / "pending.json").exists())
        self.assertFalse((work / "result.json").exists())
        self.assertEqual(read(self.lane.folder / "champion.json")["sha256"], sha(self.checkpoint))
        result = proposal.process_staged_proposal(self.lane)
        self.assertTrue(result["promoted"])
        self.assertEqual(len(self.played), 96)
        self.assertFalse((work / "pending.json").exists())
        self.assertEqual(read(shared), self.lane.pointer)

    def test_corrupt_deal_with_different_candidate_side_cannot_be_reused(self):
        spec = self.stage()
        self.mode = "interrupt"
        with self.assertRaises(RuntimeError):
            proposal.process_staged_proposal(self.lane)
        file = next((self.lane.folder / "proposals" / spec["id"] / "screen").glob("*.json.gz"))
        with gzip.open(file) as inp:
            wrong = json.load(inp)
        wrong["candidateSide"] = "B" if wrong["candidateSide"] == "A" else "A"
        record(file, wrong)
        with self.assertRaisesRegex(ValueError, "Unverifiable"):
            proposal.process_staged_proposal(self.lane)


if __name__ == "__main__":
    unittest.main()
