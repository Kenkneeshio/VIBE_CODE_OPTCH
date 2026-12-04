"""The storage representation must preserve every ragged action and sampling target."""
import copy
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import torch

import history_policy as hp
import test_buddy_target_experiment as fixtures
from test_history_policy import BASELINE


def assert_batch(test,left,right):
    for lgroup,rgroup in zip(left[:2],right[:2]):
        for a,b in zip(lgroup,rgroup,strict=True):
            torch.testing.assert_close(a,b,rtol=0,atol=0)
    torch.testing.assert_close(left[2],right[2],rtol=0,atol=0)
    if left[3] is None:test.assertIsNone(right[3])
    else:
        for a,b in zip(left[3],right[3],strict=True):torch.testing.assert_close(a,b,rtol=0,atol=0)


class ReplayCacheTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        fixtures.TargetPriorTests.setUpClass()
        cls.fixture=fixtures.TargetPriorTests()

    def sample(self):
        v1=self.fixture.menu((2.,1.,0.))
        v2=self.fixture.menu((.5,1.3,0.,-.5,1.2))
        v2["options"][1,26]+=.5
        v3=self.fixture.menu((1.,2.,-.5,3.1))
        views=[v1,v2,v3]
        model=hp.initial_policy("buddy",BASELINE,device="cpu")
        model.buddy_target_prior=self.fixture.calibration()
        rng=np.random.default_rng(101)
        games=[]
        for i in range(16):
            picks=hp.choose_batch(model,views,temperature=.82,rng=rng)
            games.append({"id":f"game-{i}","group":f"match-{i//2}","winner":("Team A","Team B")[i%2],
                          "decisions":[{**v,**p,"temperature":.82,"seat":s} for v,p,s in zip(views,picks,("A1","B2","B1"))]})
        return model,games

    def test_packed_in_shuffled_order_is_bit_exact_including_buddy_pairs(self):
        _,games=self.sample()
        train,held=hp._groups(games,47)
        self.assertTrue({g["group"] for g in held}.isdisjoint(g["group"] for g in train))
        rows=hp._positions(train,"buddy",.82)
        cache=hp._DeviceReplay(rows,"cpu",True)
        order=np.random.default_rng(211).permutation(len(rows))
        for indices in (order[:23],order[23:26],order[-1:],np.array([2,2,1])):
            expected=hp._training_menu([rows[i] for i in indices],"cpu",True)
            actual=cache.batch(indices)
            assert_batch(self,expected,actual)

    def test_fit_old_checkpoint_cached_and_streaming_and_deadline(self):
        model,games=self.sample()
        before=copy.deepcopy(model.state_dict())
        with patch.object(hp,"_cache_limit",return_value=2**25):
            cached,cachedstats=hp.fit_candidate(model,games,seed=5,passes=2,minibatch=8)
            stream,stats=hp.fit_candidate(model,games,seed=5,passes=2,minibatch=8,replay_cache_bytes=1)
            for k in cached.state_dict():torch.testing.assert_close(cached.state_dict()[k],stream.state_dict()[k],atol=0,rtol=0)
            self.assertGreater(cachedstats["replayCacheBytes"],0)
            self.assertEqual(stats["replayCacheBytes"],0)
            self.assertEqual(cachedstats["updates"],stats["updates"])
            self.assertEqual(cachedstats["validationActionStatusTV"],stats["validationActionStatusTV"])
            self.assertLess(cachedstats["behaviorMaxAbsLogPError"],1e-5)
            self.assertTrue(all(torch.equal(v,before[k]) for k,v in model.state_dict().items()))
            candidate,last=hp.fit_candidate(model,games,seed=5,deadline=time.monotonic()-1)
            self.assertTrue(last["interrupted"])
            self.assertEqual((last["updates"],last["replayCacheBytes"],last["passesCompleted"]),(0,0,0))
            self.assertTrue(all(torch.equal(p,q) for p,q in zip(model.parameters(),candidate.parameters())))
            with self.assertRaisesRegex(ValueError,"Recorded behavior"):
                for g in games:
                    for d in g["decisions"]:d["logp"]+=.25
                hp.fit_candidate(model,games,seed=5)

    def test_device_oom_streams_and_partial_deadline_keeps_only_finished_updates(self):
        model,games=self.sample()
        before=[p.clone() for p in model.parameters()]
        clock=[1.]
        loss=hp._loss
        def timed_loss(candidate,batch):
            result=loss(candidate,batch)
            if torch.is_grad_enabled():clock[0]=4.
            return result
        with patch.object(hp,"_cache_limit",return_value=10**8),patch.object(hp,"_host_cache_limit",return_value=0),\
             patch.object(hp,"_DeviceReplay",side_effect=torch.cuda.OutOfMemoryError("occupied")),\
             patch.object(hp,"time",SimpleNamespace(monotonic=lambda:clock[0])),patch.object(hp,"_loss",timed_loss):
            net,stats=hp.fit_candidate(model,games,seed=5,minibatch=8,deadline=3.)
        self.assertEqual((stats["replayCacheBytes"],stats["replayHostCacheBytes"]),(0,0))
        self.assertTrue(stats["interrupted"])
        self.assertEqual((stats["updates"],stats["passesCompleted"],stats["examplesSeen"]),(1,0,8))
        self.assertEqual(net.training_steps,model.training_steps+1)
        self.assertTrue(all(torch.equal(p,q) for p,q in zip(before,model.parameters())))
        with self.assertRaisesRegex(RuntimeError,"Non-finite"):
            hp._check_gradient_norms([torch.tensor(0.),torch.tensor(float("nan"))])

    def test_nonfinite_held_out_features_reject_fit_in_anchor_and_later_batches(self):
        model,games=self.sample()
        _,held=hp._groups(games,5)
        before=[p.detach().clone() for p in model.parameters()]
        inputs=held[-1]["decisions"]
        invalid={**inputs[-1],"base":inputs[-1]["base"].copy()}
        invalid["base"][:]=float("nan")
        for cache in (0,2**25):
            with self.subTest(cache=cache),patch.object(hp,"_cache_limit",return_value=cache),patch.object(hp,"_host_cache_limit",return_value=0):
                held[-1]["decisions"]=[*inputs[:-1],invalid]
                with self.assertRaisesRegex(ValueError,"Recorded behavior probability"):
                    hp.fit_candidate(model,games,seed=5,minibatch=8,passes=1)
                # The bad position is past the 48-decision anchor and reaches
                # only the complete post-fit validation readout.
                held[-1]["decisions"]=[*inputs*20,invalid]
                with self.assertRaisesRegex(ValueError,"Non-finite held-out"):
                    hp.fit_candidate(model,games,seed=5,minibatch=8,passes=1)
        self.assertTrue(all(torch.equal(p,q) for p,q in zip(before,model.parameters())))


if __name__=="__main__":unittest.main()
