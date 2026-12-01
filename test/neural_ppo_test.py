import importlib.util
from pathlib import Path
import unittest

import torch

spec = importlib.util.spec_from_file_location("neural_ppo", Path(__file__).parents[1] / "scripts/neural-ppo.py")
ppo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ppo)


class PolicyTests(unittest.TestCase):
    def test_clipping_both_return_signs_and_mask(self):
        # Favorable and unfavorable choices both moved too far. Padded logits must be ignored.
        logits = torch.tensor([[.9, .1], [.1, .9]]).log()
        logits = torch.cat([logits, torch.full((2, 1), 500.)], dim=1).requires_grad_()
        reference = torch.zeros(2, 3)
        mask = torch.tensor([[False, False, True], [False, False, True]])
        old = torch.full((2,), .5).log()
        loss, kl, surrogate, error, ratio = ppo.ppo_loss(logits, reference, mask,
            torch.tensor([0, 0]), old, torch.tensor([1., -1.]), .2, .3)
        self.assertTrue(torch.allclose(surrogate, torch.tensor([1.2, -.8])))
        self.assertTrue(torch.allclose(ratio, torch.tensor([1.8, .2])))
        self.assertTrue(torch.allclose(error, torch.zeros(2)))
        self.assertTrue(torch.all(kl > 0))
        loss.backward()
        self.assertTrue(torch.isfinite(logits.grad).all())
        self.assertTrue((logits.grad[:, -1] == 0).all())


if __name__ == "__main__":
    unittest.main()
