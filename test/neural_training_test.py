"""Fast checks for teacher labeling, persistent deal holdouts and action padding."""
import importlib.util
import json
import random
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

spec = importlib.util.spec_from_file_location("neural_train", Path(__file__).parents[1] / "scripts/neural-train.py")
trainer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trainer)


class NeuralTrainingTests(unittest.TestCase):
    def test_group_holdout_and_correction_targets(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "examples.jsonl"
            def dataset(count):
                with path.open("w") as f:
                    for game in range(count):
                        for seat in range(2):
                            row = dict(game=game, group=f"deal/{game}", outcome=seat, played=0, teacherChosen=0,
                                       chosen=1, features=[[0.], [1.]])
                            f.write(json.dumps(row) + "\n")
            dataset(24)
            train, validation, _ = trainer.load_rows(path, 620, "teacher")
            before = {r[2] for r in validation}
            self.assertTrue(before.isdisjoint({r[2] for r in train}))
            self.assertEqual({r[3] for r in train}, {0, 1})
            self.assertTrue(all(r[1] == 1 for r in train + validation))
            dataset(48)
            _, validation, _ = trainer.load_rows(path, 620, "teacher")
            self.assertEqual(before, {r[2] for r in validation if int(r[2].split("/")[1]) < 24})
            train, validation, _ = trainer.load_rows(path, 620, "outcome")
            self.assertTrue(all(r[1] == 0 for r in train + validation))

    def test_impact_requires_verified_evidence(self):
        row = {"seat": 0, "chosen": 1, "teacherChosen": 1, "played": 0, "terminalRescue": {
            "method": "resolved-zero-life-leader-counter-v1", "studentWinner": "p2", "defendedSeat": "p1",
            "resolvedWinner": None, "teacherIndex": 1, "playedIndex": 0, "attackingPower": 5000, "defendedPower": 6000}}
        self.assertEqual(trainer.correction_impact(row), "terminalRescue")
        row["terminalRescue"]["defendedPower"] = 5000
        self.assertEqual(trainer.correction_impact(row), "ordinary")
        row = {"teacherChosen": 0, "chosen": 1, "branch": {"teacherIndex": 0, "chosen": 1, "samples": 3,
               "method": "matched-hidden-samples-terminal-rollout-v1", "comparisons": [
                   {"index": 0, "outcomes": [0, 0, 0]}, {"index": 1, "outcomes": [1, 0, 1]}]}}
        self.assertEqual(trainer.correction_impact(row), "branchOverride")
        row["branch"]["comparisons"][1]["outcomes"][-1] = None
        self.assertEqual(trainer.correction_impact(row), "ordinary")

    def test_weights_change_gradients_and_preserve_unweighted_validation(self):
        inputs = np.asarray([[1.], [-1.]], dtype=np.float32)
        rows = [(inputs, 0, "a", 1, "ordinary"), (inputs, 1, "b", 0, "terminalRescue")]
        weights = {"terminalRescue": 3.}
        model = torch.nn.Linear(1, 1, bias=False)
        with torch.no_grad():
            model.weight.zero_()
        unweighted = trainer.epoch(model, rows, "cpu", 4, random.Random(1))
        validation = trainer.epoch(model, rows, "cpu", 4, random.Random(1), impact_weights=weights)
        self.assertEqual(unweighted, validation)
        self.assertEqual(validation["highImpact"]["terminalRescue"]["count"], 1)
        optimizer = torch.optim.SGD(model.parameters(), lr=.2)
        trainer.epoch(model, rows, "cpu", 4, random.Random(1), optimizer, weights)
        self.assertLess(model.weight.item(), 0)
        improved = trainer.epoch(model, rows, "cpu", 4, random.Random(1))
        self.assertEqual(improved["highImpact"]["terminalRescue"]["top1"], 1.)
        self.assertEqual(improved["top1"], .5)

    def test_padding_does_not_count_as_legal(self):
        policy = torch.nn.Linear(1, 1)
        with torch.no_grad():
            policy.weight.zero_()
            policy.bias.fill_(-10.)
        rows = [(np.ones((size, 1), dtype=np.float32), 0, i, 1) for i, size in enumerate((2, 7, 3))]
        metrics = trainer.epoch(policy, rows, "cpu", 8, random.Random(1))
        self.assertAlmostEqual(metrics["loss"], metrics["uniformLoss"], places=5)


if __name__ == "__main__":
    unittest.main()
