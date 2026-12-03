import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

from buddy_target_experiment import ATTACK, LEADER, ROOT, TargetPrior, TargetRule, fit_bias, training_log_probs
import buddy_target_prior as bt
import history_policy as hp


class ScoreFirstFeature(torch.nn.Module):
    format = "buddy"
    buddy_target_prior = None
    def __init__(self):
        super().__init__()
        self.register_buffer("mean",torch.zeros(1))
    def forward(self,base,context,options,owners):
        return base[:,0],context[:,0]


class TargetPriorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rule=TargetRule(json.loads((ROOT/"data/cards.json").read_bytes()))

    def menu(self,scores=(2.,1.,0.)):
        context=np.zeros(256,"f"); context[64]=1;context[49]=.5
        options=np.zeros((len(scores),48),"f")
        options[:2,0]=self.rule.index["ST01-001"]/self.rule.count
        options[:2,1]=LEADER;options[:2,2]=.25;options[:2,6]=.5
        options[:2,20]=self.rule.index["OP13-003"]/self.rule.count
        options[:2,21]=LEADER;options[:2,22]=(.5,1.);options[:2,26]=.5;options[:2,40]=ATTACK
        base=np.zeros((len(scores),272),"f");base[:,0]=scores
        return dict(phase="MAIN",actions=len(scores),base=base,context=context,options=options)

    def test_guarded_effects_duplicates_nonhits_and_lethal_targets(self):
        v=self.menu()
        def pairs(): return self.rule.pairs(v["context"],v["options"])
        self.assertEqual(pairs(),[(0,1)])
        v["context"][17]=.5;self.assertFalse(pairs())
        v["context"][17]=v["context"][49]=0;self.assertFalse(pairs())
        v=self.menu();v["options"][1,26]+=.1;self.assertFalse(pairs())
        v=self.menu();v["options"][:2,0]=self.rule.index["OP01-035"]/self.rule.count
        self.assertFalse(pairs())
        v=self.menu();v["options"]=np.vstack((v["options"],v["options"][:2]))
        self.assertFalse(pairs())
        v=self.menu();v["context"][64]=0;self.assertFalse(pairs())

    def test_other_actions_and_conditional_probability_mass(self):
        prior=TargetPrior(ScoreFirstFeature(),self.rule,3.)
        v=self.menu()
        rng=np.random.default_rng(7)
        p=prior.choose([v,self.menu((2,1,4))],1.,True,rng)
        self.assertEqual([r["index"] for r in p],[1,2])
        original=np.exp([2.,1.,0.]);original/=original.sum()
        pair_mass=original[:2].sum()
        richer=pair_mass/(1+math.exp(-2.))
        self.assertAlmostEqual(math.exp(p[0]["logp"]),richer,6)
        self.assertGreater(pair_mass-richer,0)
        self.assertEqual(prior.choose([self.menu((2,1,2.1))],1.,True,rng)[0]["index"],2)
        self.assertEqual(TargetPrior(prior.founder,self.rule,0.).choose([v],1.,True,rng)[0]["index"],0)

    def test_training_is_finite(self):
        bias=fit_bias(np.array([0.,-1.,.5]))
        self.assertTrue(0<bias<16)
        self.assertGreater(bias,1)

    def test_trainable_distribution_matches_archived_sampling_log_prob(self):
        scores=torch.tensor([2.,1.,0.,0.,1.],requires_grad=True)
        owners=torch.tensor([0,0,0,1,1]);starts=torch.tensor([0,3])
        logp=training_log_probs(scores,owners,starts,[0],[1],3.,1.)
        original=scores[:3].softmax(0)
        self.assertAlmostEqual(float(logp[:2].exp().sum().detach()),float(original[:2].sum().detach()),6)
        self.assertAlmostEqual(float(logp[:3].exp().sum().detach()),1.,6)
        self.assertTrue(torch.equal(logp[3:],scores[3:].log_softmax(0)))
        loss=-logp[1];loss.backward()
        self.assertTrue(torch.isfinite(scores.grad).all())
        prior=TargetPrior(ScoreFirstFeature(),self.rule,3.)
        samples=prior.choose([self.menu() for _ in range(128)],1.,False,np.random.default_rng(9))
        observed={p["index"] for p in samples}
        self.assertEqual(observed,{0,1,2})
        for p in samples:self.assertAlmostEqual(p["logp"],float(logp[p["index"]].detach()),6)

    def calibration(self):
        return {"schema":bt.SCHEMA,"founderSHA256":"a"*64,"cardDatabaseSHA256":bt.card_digest(),
                "poolHash":"b"*64,"rulesVersion":"buddy-20261203","encoder":"opai-public-history-20261203.1",
                "bias":3.,"inputDimensions":[272,256,48]}

    def test_native_eval_and_probability_match_independent_adapter(self):
        base=ScoreFirstFeature();native=ScoreFirstFeature();native.buddy_target_prior=self.calibration()
        r=np.random.default_rng(45)
        menus=[self.menu(tuple(s)) for s in r.uniform(-4,4,(256,3))]
        menus += [self.menu((2.,1.,2.)),self.menu((2.,2.,2.))]
        calibrated=TargetPrior(base,self.rule,3.)
        reference=calibrated.choose(menus,.82,True,r)
        actual=hp.choose_batch(native,menus,temperature=.82,greedy=True,rng=r)
        self.assertEqual([p["index"] for p in actual],[p["index"] for p in reference])
        np.testing.assert_allclose([p["logp"] for p in actual],[p["logp"] for p in reference],atol=1e-6)
        empty=self.menu();empty["context"][49]=0
        self.assertEqual(hp.choose_batch(native,[empty],greedy=True),hp.choose_batch(base,[empty],greedy=True))

    def test_checkpoint_sampling_and_opt_in_learner(self):
        baseline=ROOT/"data/training/karoo-counterfactual-20261202/baseline.json.gz"
        founder=hp.initial_policy("buddy",baseline,device="cpu")
        config=self.calibration()
        v=self.menu()
        v.update(seat="A1",temperature=.82)
        rng=np.random.default_rng(77)
        def episodes(policy):
            return [dict(id=i,winner=("Team A","Team B")[i%2],decisions=[{**v,**p}]) for i,p in
                    enumerate(hp.choose_batch(policy,[v]*40,rng=rng,temperature=.82))]
        games=episodes(founder)
        old_params=[p.detach().clone() for p in founder.parameters()]
        fitted,s=hp.fit_candidate(founder,games,seed=55,buddy_target_prior=config,passes=1,minibatch=8)
        self.assertEqual(fitted.buddy_target_prior,config)
        self.assertIsNone(founder.buddy_target_prior)
        self.assertTrue(all(torch.equal(p,q) for p,q in zip(founder.parameters(),old_params)))
        self.assertLess(s["behaviorMaxAbsLogPError"],.001)
        with tempfile.TemporaryDirectory() as d:
            file=Path(d)/"buddy.pt";hp.save_policy(fitted,file)
            resumed=hp.load_policy(file,"buddy","cpu")
            self.assertEqual(resumed.buddy_target_prior,config)
            self.assertTrue(resumed.optimizer_state["state"])
            new,s2=hp.fit_candidate(resumed,episodes(resumed),seed=56,passes=1,minibatch=8)
            self.assertEqual(new.buddy_target_prior,config)
            self.assertLess(s2["behaviorMaxAbsLogPError"],.001)
            with self.assertRaises(ValueError):hp.load_policy(file,"duel","cpu")
            priorfile=Path(d)/"cal.json";priorfile.write_text(json.dumps(config))
            with self.assertRaises(ValueError):
                hp.load_buddy_target_calibration(priorfile,founder_sha256="f"*64,pool_hash=config["poolHash"],
                                                   rules_version=config["rulesVersion"],encoder=config["encoder"])


if __name__=="__main__":
    unittest.main()
