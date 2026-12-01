"""Regression tests for folding a learned bounded terminal-risk head into OPAI."""
import importlib.util
import unittest
from pathlib import Path

import torch
from torch import nn

spec = importlib.util.spec_from_file_location("risk", Path(__file__).parents[1] / "scripts/neural-risk-train.py")
risk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(risk)
transfer_spec = importlib.util.spec_from_file_location("transfer", Path(__file__).parents[1] / "scripts/neural-risk-rebase.py")
transfer = importlib.util.module_from_spec(transfer_spec)
transfer_spec.loader.exec_module(transfer)


class FoldTests(unittest.TestCase):
    def test_fold_matches_bounded_parallel_network_and_leaves_base_untouched(self):
        torch.manual_seed(620)
        mlp = nn.Sequential(nn.Linear(200, 5), nn.ReLU(), nn.Linear(5, 3), nn.ReLU(), nn.Linear(3, 1))
        base = {"encoderVersion":"roger-public-v2","mean": [0.]*200,"scale":[1.]*200, "layers":[{"weight":m.weight.detach().tolist(),"bias":m.bias.detach().tolist()}
                                            for m in mlp if isinstance(m, nn.Linear)]}
        head = nn.Sequential(nn.Linear(len(risk.COLUMNS), 4), nn.ReLU(), nn.Linear(4, 1))
        threshold, span, strength = -.1, .4, 4.
        with torch.no_grad():
            merged = risk.fold(base, head, threshold, span, strength)
            self.assertEqual(len(base["layers"][0]["weight"]), 5)
            x = torch.randn(50, 200)
            expected = mlp(x)-strength*((head(x[:,risk.COLUMNS])-threshold)/span).clamp(0,1)
            actual = risk.pto.network(merged,"cpu")(x)
            torch.testing.assert_close(actual,expected,atol=5e-6,rtol=1e-5)
            self.assertTrue(((mlp(x)-actual)>=-1e-6).all())
            self.assertTrue(((mlp(x)-actual)<=strength+1e-6).all())

    def test_transfer_keeps_same_penalty_on_a_different_base(self):
        torch.manual_seed(78)
        def make(width):
            layers = [nn.Linear(200,width), nn.Linear(width,3), nn.Linear(3,1)]
            return {"encoderVersion":"roger-public-v2","mean":[0.]*200,"scale":[1.]*200,
                    "layers":[{"weight":m.weight.detach().tolist(),"bias":m.bias.detach().tolist()} for m in layers]}
        first = make(4)
        target = make(7)
        aux = nn.Sequential(nn.Linear(len(risk.COLUMNS),3), nn.ReLU(), nn.Linear(3,1))
        donor = risk.fold(first,aux,.1,.7,6.)
        donor["auxiliaryTerminalRisk"] = {"method":"test"}
        result = transfer.rebase(donor,first,target)
        x = torch.randn(12,200).numpy()
        expected = transfer.scores(donor,x)-transfer.scores(first,x)
        actual = transfer.scores(result,x)-transfer.scores(target,x)
        self.assertLess(abs(actual-expected).max(), 1e-8)
        target["scale"][risk.COLUMNS[0]]=2.
        self.assertFalse(transfer.compatible(donor,first,target))
        with self.assertRaises(ValueError):
            transfer.rebase(donor,first,target)


if __name__ == "__main__":
    unittest.main()
