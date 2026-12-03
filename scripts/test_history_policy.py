"""Exercise the inherited scorer and the on-policy history learner without updating live checkpoints."""
import base64
import gzip
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

import history_policy as hp


BASELINE = Path(__file__).resolve().parents[1] / "data/training/karoo-counterfactual-20261202/baseline.json.gz"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
def wire(array):
    return base64.b64encode(np.asarray(array,dtype="<f4").tobytes()).decode("ascii")


class HistoryPolicyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        cls.duel = hp.initial_policy("duel", BASELINE, device=DEVICE)
        cls.old = json.loads(gzip.decompress(BASELINE.read_bytes()))

    def test_transfer_preserves_every_initial_logit_and_lane_isolation(self):
        rnd = np.random.default_rng(200)
        xs = rnd.uniform(-1,1,(7,hp.BASE)).astype("f4")
        wanted = ((xs-self.old["mean"])/self.old["scale"]).clip(-8,8)
        for i, layer in enumerate(self.old["layers"]):
            wanted = wanted@np.array(layer["weight"]).T+layer["bias"]
            if i < 2:
                wanted = wanted.clip(0)
        maps = [(xs[:3],rnd.normal(size=hp.CONTEXT).astype("f4"),rnd.normal(size=(3,hp.STATUS)).astype("f4")),
                (xs[3:],rnd.normal(size=hp.CONTEXT).astype("f4"),rnd.normal(size=(4,hp.STATUS)).astype("f4"))]
        with torch.no_grad():
            pack = hp._pack(maps,DEVICE)
            for model in [self.duel,hp.initial_policy("buddy",BASELINE,device=DEVICE)]:
                scores,values = model(*pack[:-1])
                np.testing.assert_allclose(scores.cpu().numpy(),wanted.flatten(),atol=.001,rtol=.0001)
                self.assertTrue(values.eq(0).all())
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"saved.pt"
            hp.save_policy(self.duel,path)
            restored = hp.load_policy(path, "duel",DEVICE)
            self.assertEqual(hp.policy_info(self.duel),hp.policy_info(restored))
            with self.assertRaisesRegex(ValueError,"mismatch"):
                hp.load_policy(path, "buddy",DEVICE)
        self.assertEqual(hp._winner("buddy","Team B","B2"),1)
        self.assertEqual(hp._winner("buddy","B","A2"),-1)

    def test_on_policy_updates_use_status_and_the_order_of_past_actions(self):
        base = np.tile(np.array(self.old["mean"],dtype="f4"),(2,1))
        opts = np.zeros((2,hp.STATUS),"f4")
        opts[:,0] = [-1,1]
        def view(recent):
            c = np.zeros(hp.CONTEXT,"f4")
            # Same two observed actions in opposite order.
            c[-20],c[-10] = (-1,1) if recent else (1,-1)
            return dict(base=wire(base),context=wire(c),options=wire(opts),actions=2)
        g=np.random.default_rng(111)
        games=[]
        for i in range(64):
            recent=i%2
            views=[view(recent),view(1-recent)]
            choices=hp.choose_batch(self.duel,views,temperature=.8,rng=g)
            winner = "p1" if recent==choices[0]["index"] else "p2"
            games.append(dict(id=i,winner=winner,decisions=[
                dict(**v,**pick,seat=s) for v,pick,s in zip(views,choices,("p1","p2"))]))
        before=[p.clone() for p in self.duel.parameters()]
        fitted,stats=hp.fit_candidate(self.duel,games,seed=211,lr=.001,minibatch=16,passes=3)
        self.assertGreater(stats["updates"],0)
        self.assertGreater(stats["validationGames"],0)
        self.assertGreaterEqual(stats["validationApproxKL"],0)
        self.assertLess(stats["behaviorMaxAbsLogPError"],.0001)
        self.assertTrue(all(torch.equal(x,y) for x,y in zip(before,self.duel.parameters())))
        with torch.no_grad():
            p=hp._pack([hp._decode(view(0)),hp._decode(view(1))],DEVICE)
            scores=fitted(*p[:-1])[0].reshape(2,2)
            self.assertGreater(abs((scores[0,0]-scores[0,1]-scores[1,0]+scores[1,1]).item()),1e-5)
            swapped=p[2].roll(1,0)
            changed=fitted(p[0],p[1],swapped,p[3])[0].reshape(2,2)
            self.assertFalse(torch.allclose(scores,changed))
        for g in games:
            for row in g["decisions"]:
                row["logp"]+=.1
        with self.assertRaisesRegex(ValueError,"Recorded behavior"):
            hp.fit_candidate(self.duel,games,seed=11,passes=1)


if __name__=="__main__":
    unittest.main()
