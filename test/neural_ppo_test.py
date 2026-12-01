import importlib.util
from pathlib import Path
import unittest
import tempfile
import json
import hashlib

import torch
import numpy as np

spec = importlib.util.spec_from_file_location("neural_ppo", Path(__file__).parents[1] / "scripts/neural-ppo.py")
ppo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ppo)


class PolicyTests(unittest.TestCase):
    def test_simulator_transfer_gate_uses_training_only_and_rejects_shared_deals(self):
        rows=[(None,0,0,label,"p1",str(i),None,np.ones(47,np.float32)) for i,label in enumerate([1,1,0])]
        old=np.full(3,.5)
        prior={"encoder":"opai-board-value-v1","datasetVersion":"test","corpusGroups":[],
               "layers":[{"weight":[[0.]*47],"bias":[3.]}]}
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"prior.json"
            path.write_text(json.dumps(prior))
            adjusted,stats=ppo.use_simulator_prior(rows,2,old,path,"cpu")
            self.assertEqual(stats["status"],"used")
            self.assertGreater(adjusted[-1],old[-1])
            prior["layers"][0]["bias"]=[-3.]
            path.write_text(json.dumps(prior))
            adjusted,stats=ppo.use_simulator_prior(rows,2,old,path,"cpu")
            self.assertEqual(stats["status"],"retained-crossfit")
            np.testing.assert_array_equal(adjusted,old)
            prior["corpusGroups"]=[hashlib.sha256(b"deal/2").hexdigest()]
            path.write_text(json.dumps(prior))
            self.assertEqual(ppo.use_simulator_prior(rows,2,old,path,"cpu")[1]["status"],"overlapping-deal")

    def test_value_predictions_hold_out_the_entire_scored_game(self):
        torch.set_num_threads(1)
        def rows(groups, flipped):
            return [(np.zeros((2,200),np.float32),0,-.69,int(g%2) ^ int(g==flipped),"p1",str(g))
                    for g in groups for _ in range(2)]
        def score(flipped):
            tr,va,_=ppo.crossfit_advantages(rows(range(18),flipped),rows(range(18,22),None),42,"cpu",1.)
            return [r[3]-r[6] for r in tr if r[5]=="3"]
        np.testing.assert_allclose(score(None),score(3),atol=1e-6)

    def test_two_seats_share_validation_deal_but_receive_opposite_returns(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"games.jsonl"
            rows=[]
            for game in range(24):
                group="unit-self/"+str(game)
                for seat in ("p1","p2"):
                    row={"group":group,"seat":seat,"ply":0 if seat=="p1" else 3,"outcome":int(seat=="p1"),"features":[[0.],[1.]],
                         "played":0,"oldLogP":-0.693}
                    if seat=="p2":row["replay"]={"group":group,"student":"p1","winner":"p1"}
                    rows.append(row)
            def check():
                path.write_text("".join(json.dumps(row)+"\n" for row in rows))
                return ppo.read_data(path,{"mean":[0.],"scale":[1.]},{"games":24,"decisions":48,"learningSeats":"both"},620)
            train,valid,_=check()
            self.assertFalse({r[5] for r in train}&{r[5] for r in valid})
            self.assertEqual({(r[4],r[3]) for r in train},{("p1",1),("p2",0)})
            rows[1]["ply"]=0
            with self.assertRaisesRegex(ValueError,"ply order"):check()
            rows[1]["ply"]=3
            rows.append({**rows[0],"ply":4})
            with self.assertRaisesRegex(ValueError,"after completed"):check()
            rows.pop()
            rows[1]["outcome"]=1
            with self.assertRaises(ValueError):check()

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
