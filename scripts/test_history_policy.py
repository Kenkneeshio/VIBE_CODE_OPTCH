"""Exercise the inherited scorer and the on-policy history learner without updating live checkpoints."""
import base64
import gzip
import json
import tempfile
import unittest
import zlib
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
        opts[:,9] = [0,1]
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
        self.assertGreater(stats["validationHistoryTV"],0)
        self.assertGreater(stats["validationActionStatusTV"],0)
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"trained.pt"
            hp.save_policy(fitted,path)
            resumed=hp.load_policy(path,"duel",DEVICE)
            self.assertEqual(resumed.training_steps,stats["updates"])
            self.assertTrue(resumed.optimizer_state["state"])
            previous=[w.clone() for w in resumed.parameters()]
            continued,follow=hp.fit_candidate(self.duel,games,seed=211,lr=.001,minibatch=16,passes=1,
                                                starting_candidate=resumed)
            self.assertEqual(follow["startingOptimizerSteps"],resumed.training_steps)
            self.assertEqual(continued.training_steps,resumed.training_steps+follow["updates"])
            self.assertLess(follow["behaviorMaxAbsLogPError"],.0001)
            self.assertTrue(all(torch.equal(x,y) for x,y in zip(previous,resumed.parameters())))
            self.assertTrue(all(torch.equal(x,y) for x,y in zip(before,self.duel.parameters())))
            plain,_=hp.fit_candidate(self.duel,games,seed=211,lr=.001,minibatch=16,passes=1)
            explicit,_=hp.fit_candidate(self.duel,games,seed=211,lr=.001,minibatch=16,passes=1,starting_candidate=None)
            for x,y in zip(plain.parameters(),explicit.parameters()):
                torch.testing.assert_close(x,y,rtol=1e-5,atol=1e-7)
            self.assertTrue(any(not torch.allclose(x,y) for x,y in zip(continued.parameters(),plain.parameters())))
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

    def test_lossless_wire_preserves_all_feature_bits_and_sampled_actions(self):
        rng=np.random.default_rng(44)
        base=rng.normal(size=(7,hp.BASE)).astype("<f4")
        context=rng.normal(size=hp.CONTEXT).astype("<f4")
        status=rng.normal(size=(7,hp.STATUS)).astype("<f4")
        raw=base.tobytes()+context.tobytes()+status.tobytes()
        codec=zlib.compressobj(1,wbits=-15)
        codecs={"deflate-f32-v1":codec.compress(raw)+codec.flush()}
        if hp.zstandard is not None:
            codecs["zstd-f32-v1"]=hp.zstandard.ZstdCompressor(level=-5).compress(raw)
        old=dict(actions=7,base=wire(base),context=wire(context),options=wire(status))
        for name,compressed in codecs.items():
            coded=dict(actions=7,codec=name,features=base64.b64encode(compressed).decode())
            for a,b in zip(hp._decode(coded),hp._decode(old)):
                np.testing.assert_array_equal(a.view("<u4"),b.view("<u4"))
            for greedy in [True,False]:
                first=hp.choose_batch(self.duel,[old],greedy=greedy,rng=np.random.default_rng(55))
                second=hp.choose_batch(self.duel,[coded],greedy=greedy,rng=np.random.default_rng(55))
                self.assertEqual(first,second)


if __name__=="__main__":
    unittest.main()
