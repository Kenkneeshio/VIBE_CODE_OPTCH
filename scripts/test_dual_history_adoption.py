import copy
import gzip
import hashlib
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import torch

import dual_history_adoption as a
from dual_history_rollouts import gate
from dual_history_small_gains import frozen_runtime, unseen_deals
from history_policy import HistoryPolicy, save_policy


class AdoptionTest(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(1)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.run = Path(tmp.name).resolve() / "test"
        lane_dir = self.run / "duel"
        self.cohort = self.run / a.CONFIRMATION / "confirmation"
        for folder in (lane_dir, self.cohort):
            folder.mkdir(parents=True)
        self.parent = HistoryPolicy("duel", "a"*64)
        self.candidate = copy.deepcopy(self.parent)
        with torch.no_grad():
            next(self.candidate.parameters()).add_(.1)
        for name, model in (("incumbent",self.parent), ("challenger",self.candidate)):
            save_policy(model,self.cohort/(name+".pt"))
        old = self.cohort/"incumbent.pt"
        self.ptr = {"path":str(old), "version":"old", "sha256":a.sha(old)}
        self.chosen = a.sha(self.cohort/"challenger.pt")
        a.write(lane_dir/"champion.json",self.ptr)
        self.lane = SimpleNamespace(name="duel",folder=lane_dir,pointer=self.ptr,champ=self.parent,
            args=SimpleNamespace(storage=self.run/"registry"),state={},run={"runId":"test"},size=2,
            learner=self.parent,display=SimpleNamespace(update=lambda *args,**kwargs:None))
        self.receipt = {"challengerSHA256":self.chosen,"incumbentSHA256":self.ptr["sha256"],
            "planSHA256":"p","traceIndexSHA256":"t","runId":"test"}
        a.write(self.cohort.parent/"receipt.json",self.receipt)
        self.evidence = {"qualified":True,"wins":811,"losses":725,"draws":0,"pairs":768}
        self.dest = lane_dir/"adoptions"/a.CONFIRMATION
        self.shared = self.lane.args.storage/"champions/duel.json"

    def process(self):
        with patch.object(a,"verified_receipt",return_value=self.receipt), patch.object(a,"confirmation_evidence",return_value=self.evidence):
            return a.process_confirmed_duel(self.lane)

    def test_promotion_publishes_own_checkpoint_and_records_exactly_once(self):
        a.write(self.lane.folder/"learner.json",{"parentSha":self.ptr["sha256"]})
        result=self.process()
        self.assertTrue(result["promoted"])
        self.assertEqual(self.lane.pointer,a.read(self.shared))
        self.assertEqual(a.read(self.lane.folder/"champion.json")["sha256"],self.chosen)
        self.assertEqual(a.sha(Path(self.lane.pointer["path"])),self.chosen)
        self.assertTrue(torch.equal(next(self.lane.champ.parameters()),next(self.candidate.parameters())))
        self.assertFalse((self.lane.folder/"learner.json").exists())
        self.assertIsNone(self.process())

    def test_superseded_local_or_shared_parent_is_preserved(self):
        newcomer={"sha256":self.chosen,"path":str(self.cohort/"challenger.pt"),"version":"other legitimate promotion"}
        a.write(self.shared,newcomer)
        result=self.process()
        self.assertEqual(result["status"],"superseded")
        self.assertFalse(result["promoted"])
        self.assertEqual(a.read(self.shared),newcomer)
        self.assertEqual(a.read(self.lane.folder/"champion.json"),self.ptr)
        self.assertFalse((self.dest/"champion.pt").exists())

    def test_failed_confirmation_and_other_lane_cannot_promote(self):
        self.lane.name="buddy"
        self.assertIsNone(self.process())
        self.lane.name="duel"
        self.evidence["qualified"]=False
        self.assertEqual(self.process()["status"],"rejected")
        self.assertFalse(self.shared.exists())
        self.assertEqual(a.read(self.lane.folder/"champion.json"),self.ptr)

    def test_restarts_after_partial_registry_write_without_reapplying_to_newer_parent(self):
        original=a.write
        def interrupted(path,obj):
            if path==self.shared:
                raise OSError("simulated crash")
            original(path,obj)
        with patch.object(a,"write",interrupted),self.assertRaisesRegex(OSError,"simulated crash"):
            self.process()
        self.assertTrue((self.dest/"pending.json").exists())
        self.assertFalse((self.dest/"result.json").exists())
        self.assertEqual(a.read(self.lane.folder/"champion.json")["sha256"],self.chosen)
        self.lane.pointer=a.read(self.lane.folder/"champion.json")
        self.lane.champ=a.load_policy(self.lane.pointer["path"],"duel","cpu")
        self.assertTrue(self.process()["promoted"])
        self.assertFalse((self.dest/"pending.json").exists())
        self.assertEqual(a.read(self.shared),self.lane.pointer)

    def test_complete_schedule_and_paired_counts_recomputed_from_replay(self):
        trial=self.run/a.CONFIRMATION
        audit=self.run/"duel-small-gains-v1"; src=audit/"minute-180"
        seed="independent-duel-promotion-confirmation/v1/test/look-180"
        specs=unseen_deals(self.lane.size,{"seed":seed},a.PAIRS)
        self.assertEqual((a.PAIRS,a.ALPHA,len(specs)),(768,.0125,1536))
        fake_rows=[{**s,"winner":s["candidateSide"] if s["pair"]<100 else "p1","moves":2,"policyMenuVersion":2} for s in specs]
        counts=gate(fake_rows)
        pool={"poolHash":"pool","deckOrderHash":"order","rulesVersion":"rules","encoder":"encoder","deckCount":self.lane.size}
        self.lane.state.update(poolHash="pool",featureEncoder="encoder",rulesVersion="rules")
        shape={"poolHash":"pool","deckOrderHash":"order","encoder":"encoder","rulesVersion":"rules",
            "deckCount":2,"runtime":{},"incumbent":{"sha256":self.ptr["sha256"]},"challenger":{"sha256":self.chosen}}
        a.write(src/"pin.json",shape); a.write(src/"results.json",{})
        a.write(audit/"plan.json",{"looks":[{"seed":"other-registered-discovery"}]})
        plan={**{k:self.receipt[k] for k in ("challengerSHA256","incumbentSHA256")}, "sourceLook":180,"format":"duel","seed":seed,
            "auditPinSHA256":a.sha(src/"pin.json"),"auditResultsSHA256":a.sha(src/"results.json"),"auditMenuVersion":2,
            "auditPlanSHA256":a.sha(audit/"plan.json"),"pairsPerLook":768,"oneSidedAlphaPerLook":.0125}
        a.write(trial/"plan.json",plan)
        a.write(self.cohort/"pin.json",{**shape,**{k:plan[k] for k in ("auditPinSHA256","auditResultsSHA256")},"planSHA256":a.fingerprint(plan)})
        a.write(self.cohort/"schedule.json",{"games":specs,"identity":{"games":len(specs),"scheduleSHA256":a.fingerprint(specs),
            "pinSHA256":a.sha(self.cohort/"pin.json")}})
        games=self.cohort/"games";games.mkdir()
        for spec in specs:(games/(spec["id"]+".json.gz")).touch()
        a.write(self.cohort/"traces.json",{spec["id"]+".json.gz":"hash" for spec in specs}); a.write(self.cohort/"results.json",{})
        claim={**self.receipt,**counts,**pool,"games":1536,"pairs":768,"pairSplits":768-counts["pairWins"]-counts["pairLosses"],
            "alpha":.0125,"policyMenuVersion":2,"qualified":True,"checkpointPath":str(self.cohort/"challenger.pt"),
            "pinSHA256":a.sha(self.cohort/"pin.json"),"planSHA256":a.sha(trial/"plan.json"),"scheduleSHA256":a.fingerprint(specs),
            "traceIndexSHA256":a.sha(self.cohort/"traces.json"),"resultsSHA256":a.sha(self.cohort/"results.json"),
            "auditPinSHA256":plan["auditPinSHA256"],"auditResultsSHA256":plan["auditResultsSHA256"]}
        with patch.object(a,"pool_info",return_value=pool),patch.object(a,"replay",return_value=fake_rows):
            proof=a.confirmation_evidence(self.lane,claim)
            self.assertEqual((proof["wins"],proof["rulesVerifiedGames"],proof["pairWins"]),(868,1536,100))
            with self.assertRaisesRegex(ValueError,"terminal results"):
                a.confirmation_evidence(self.lane,{**claim,"wins":867})
            (games/"pair767-1.json.gz").unlink()
            with self.assertRaisesRegex(ValueError,"incomplete"):
                a.confirmation_evidence(self.lane,claim)

    def test_real_rules_replay_rejects_a_forged_terminal_winner_even_with_matching_file_hash(self):
        f=json.loads((a.ROOT/"test/fixtures/duel-bird-arena.json").read_bytes())
        frozen_runtime(self.cohort/"implementation")
        pool_dir=self.cohort/"pools";pool_dir.mkdir()
        p={"format":"duel","decks":f["decks"],"encoder":"opai-public-history-20261203.1","rulesVersion":"catalog-20261203.1",
           "poolHash":hashlib.sha256("\n".join(d["id"] for d in f["decks"]).encode()).hexdigest()}
        with gzip.open(pool_dir/"duel-pool.json.gz","wt") as out:json.dump(p,out)
        spec={"id":"pair000-0","first":f["first"],"seed":f["seed"],"deckIndices":[0,1],"candidateSide":"p1","pair":0}
        js="""import {createRolloutService} from './scripts/dual-history-rollout.mjs';
import {readFileSync} from 'node:fs';
const {spec, choices}=JSON.parse(readFileSync(0,'utf8'));const rules=createRolloutService();
let d=rules.handle({op:'start',format:'duel',policyMenuVersion:2,games:[spec]});
for(const index of choices)d=rules.handle({op:'step',choices:[{id:spec.id,index}]});
process.stdout.write(JSON.stringify({...spec,...d.done[0]}));"""
        game=json.loads(subprocess.check_output(["node","--input-type=module","-e",js],cwd=a.ROOT,
            env={**os.environ,"OPAI_HISTORY_POOL_DIR":str(pool_dir)},input=json.dumps({"spec":spec,"choices":f["halves"][0]["choices"]}).encode()))
        dest=self.cohort/"games"/"pair000-0.json.gz";dest.parent.mkdir()
        def archive(g):
            with gzip.open(dest,"wt") as out:json.dump(g,out)
            a.write(self.cohort/"traces.json",{dest.name:a.sha(dest)})
        archive(game)
        result=a.replay(self.cohort,[spec])
        self.assertEqual((len(result),result[0]["winner"],result[0]["moves"]),(1,"p1",91))
        archive({**game,"winner":"p2"})
        with self.assertRaisesRegex(ValueError,"terminal state mismatch"):a.replay(self.cohort,[spec])
        game["trace"][0]["choice"]=999;archive(game)
        with self.assertRaisesRegex(ValueError,"illegal or divergent"):a.replay(self.cohort,[spec])


if __name__=="__main__":
    unittest.main()
