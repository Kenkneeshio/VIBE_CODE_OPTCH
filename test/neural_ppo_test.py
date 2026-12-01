import importlib.util
from pathlib import Path
import unittest
import tempfile
import json
import hashlib
import random
from types import SimpleNamespace

import torch
import numpy as np

spec = importlib.util.spec_from_file_location("neural_ppo", Path(__file__).parents[1] / "scripts/neural-ppo.py")
ppo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ppo)


class PolicyTests(unittest.TestCase):
    def test_advantage_scale_is_fitted_only_on_training_and_keeps_preference_labels(self):
        def row(value):
            return (None,0,-.5,0,"p1","game",value,[1,0])
        train,valid,rms=ppo.scale_advantages([row(-.25),row(.25)],[row(2.)])
        self.assertEqual(rms,.25)
        self.assertEqual([r[6] for r in train],[-1,1])
        self.assertEqual(valid[0][6:],(8.,[1,0]))
        self.assertEqual(ppo.scale_advantages([row(0.)],[row(0.)])[1][0][6],0.)

    def test_full_tournament_gradient_matches_single_pod_step_for_unequal_microbatches(self):
        torch.set_num_threads(1)
        rows=[]
        for i in range(11):
            x=np.array([[.25*i],[1+i/10]],dtype=np.float32)
            rows.append((x,i%2,-np.log(2.),float(i%2),"p1","g"+str(i),None))
        reference=torch.nn.Linear(1,1,bias=False)
        with torch.no_grad():reference.weight.zero_()
        config=dict(pod_by_game={r[5]:("pA" if j<5 else "pB") for j,r in enumerate(rows)},
                    temperature=1.,clip=.15,kl=.25)
        weights=[]
        for size in (2,16):
            model=torch.nn.Linear(1,1,bias=False)
            model.load_state_dict(reference.state_dict())
            optimizer=torch.optim.SGD(model.parameters(),lr=.001)
            metrics=ppo.run_epoch(model,reference,rows,SimpleNamespace(batch_size=size,**config),
                random.Random(42),{"p1":.5},"cpu",optimizer)
            self.assertEqual(metrics["optimizerSteps"],2)
            weights.append(model.weight.detach().clone())
        torch.testing.assert_close(*weights)

    def test_incomplete_tournament_or_shared_validation_tournament_rejected(self):
        opponents=[[(0,1),(2,3)],[(0,2),(1,3)],[(0,3),(1,2)]]
        tables=[{"stage":stage,"meeting":mt,"seats":pair if mt%2 else pair[::-1],"pod":0}
                for stage,pairs in enumerate(opponents,1) for mt in range(1,5) for pair in pairs]
        groups={str(i):"pod" for i in range(24)}
        meta={"entrantsPerTournament":4,"tournaments":tables,"results":[{"game":i,"winner":"p1"} for i in range(24)]}
        ppo.validate_pods(meta,groups,set(groups),set())
        with self.assertRaisesRegex(ValueError,"split across"):
            ppo.validate_pods(meta,groups,set(groups)-{"0"},{"0"})
        meta["tournaments"]=tables[:-1]
        with self.assertRaisesRegex(ValueError,"Partial"):
            ppo.validate_pods(meta,groups,set(groups),set())
        meta["tournaments"]=[{**e,"seats":e["seats"][::-1]} if e["stage"]==1 and e["meeting"]==2 else e for e in tables]
        with self.assertRaisesRegex(ValueError,"rematch seat"):
            ppo.validate_pods(meta,groups,set(groups),set())
        meta["tournaments"]=[{**e,"stage":2} for e in tables[:8]]+tables[:8]+tables[16:]
        with self.assertRaisesRegex(ValueError,"Repeated opponent"):
            ppo.validate_pods(meta,groups,set(groups),set())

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
