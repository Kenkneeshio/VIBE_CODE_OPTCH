import copy
import gzip
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import torch

import dual_history_small_gains as audit
from history_policy import initial_policy,save_policy


def write_pool(run,data):
    folder=run/"pools";folder.mkdir(exist_ok=True)
    with gzip.open(folder/"duel-pool.json.gz","wb") as f:f.write(json.dumps(data).encode())


class SmallGainTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.run=Path(temp.name)
        self.start=1700000000.
        audit.publish(self.run/"run.json",{"startedAt":audit.utc(self.start),"runId":"unit-test","endsUnix":self.start+14400})
        self.plan=audit.register(self.run,self.start+5);self.look=self.plan["looks"][0]
        self.inc=self.run/"duel/founder.pt";self.inc.parent.mkdir()
        self.inc.write_bytes(b"incumbent")
        self.pool={"format":"duel","poolHash":"frozen-decks","deckOrderHash":"order","encoder":"enc","rulesVersion":"duel",
                   "decks":[{"id":"one"},{"id":"two"}]}
        write_pool(self.run,self.pool)

    def epoch(self,number,at,checkpoint=b"model",status="complete"):
        folder=self.run/"duel"/f"epoch-{number:04}"/"attempt-1";folder.mkdir(parents=True,exist_ok=True)
        file=folder/"candidate.pt";file.write_bytes(checkpoint)
        meta={"format":"duel","epoch":number,"attempt":1,"status":status,"workerRevision":"revision-test","finishedAt":audit.utc(at),
              "champion":{"path":str(self.inc),"version":"founder","sha256":audit.sha(self.inc)},"candidateSha256":audit.sha(file),
              "poolHash":self.pool["poolHash"],"rulesVersion":self.pool["rulesVersion"],"featureEncoder":self.pool["encoder"]}
        audit.publish(folder/"epoch.json",meta)
        return folder

    def test_clock_selection_is_first_eligible_and_pin_survives_restarts(self):
        at=self.look["atUnix"]
        self.epoch(1,at-1)
        self.epoch(2,at,b"skip","evaluating")
        chosen=self.epoch(3,at+7,b"selected")
        self.epoch(4,at+30,b"later")
        self.assertIsNone(audit.pin(self.run,self.plan,self.look,at-1,lambda p:{}))
        self.assertIsNone(audit.pin(self.run,self.plan,self.look,at+1,lambda p:{}))
        entry=audit.pin(self.run,self.plan,self.look,at+40,lambda p:{})
        self.assertEqual(entry["epoch"],3)
        self.assertEqual(entry["challenger"]["sha256"],audit.sha(chosen/"candidate.pt"))
        folder=self.run/audit.AUDIT/"minute-90"
        for f in (chosen/"candidate.pt",self.inc):f.write_bytes(b"replaced later")
        self.epoch(2,at,b"late-write")
        rerun_plan=audit.register(self.run,at+70)
        self.assertEqual(rerun_plan,self.plan)
        self.assertEqual(audit.pin(self.run,rerun_plan,self.look,at+80,lambda p:None),entry)
        self.assertEqual((folder/"challenger.pt").read_bytes(),b"selected")
        self.assertEqual((folder/"incumbent.pt").read_bytes(),b"incumbent")
        second=self.plan["looks"][1]
        self.epoch(5,second["atUnix"]+4,b"look-two")
        later=audit.pin(self.run,self.plan,second,second["atUnix"]+12,lambda p:{})
        self.assertEqual(later["epoch"],5)
        self.assertNotEqual(self.look["seed"],second["seed"])

    def test_deadline_and_lineage_drift(self):
        at=self.look["atUnix"]
        self.epoch(2,at+2)
        self.assertIsNone(audit.pin(self.run,self.plan,self.look,self.plan["endsUnix"],lambda p:{}))
        self.inc.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError,"lineage"):
            audit.pin(self.run,self.plan,self.look,at+3,lambda p:{})
        self.assertFalse((self.run/audit.AUDIT/"minute-90/pin.json").is_file())

    def test_paired_small_effect_and_no_claim_on_partial_or_retrospective_results(self):
        rows=audit.unseen_deals(12,self.look,audit.PAIRS)
        self.assertTrue(any(a["deckIndices"][0]==a["deckIndices"][1] for a in rows))
        other=audit.unseen_deals(12,self.plan["looks"][1],audit.PAIRS)
        self.assertTrue({r["seed"] for r in rows}.isdisjoint(r["seed"] for r in other))
        for row in rows:
            pair=row["pair"];side=row["candidateSide"]
            row["winner"]=side if pair<63 else ("p1" if side=="p2" else "p2") if pair<87 else "p1"
        stats=audit.evidence(rows,self.plan,self.look)
        self.assertEqual((stats["pairedWins"],stats["pairedLosses"],stats["pairedTies"]),(63,24,681))
        self.assertTrue(.50<stats["scoreRate"]<.55)
        self.assertTrue(stats["confirmedAtPrespecifiedAlpha"])
        self.assertLess(stats["challengerOneSidedP"],.0125)
        self.assertGreater(stats["discordantExact97p5Interval"][0],.5)
        self.assertLess(stats["pairedWinRate95ExactConservative"][0],stats["winRate"])
        self.assertGreater(stats["pairedWinRate95ExactConservative"][1],stats["winRate"])
        with self.assertRaisesRegex(ValueError,"Incomplete"):
            audit.evidence(rows[:-2],self.plan,self.look)
        late={**self.plan,"registeredAtUnix":self.look["atUnix"]+1}
        self.assertFalse(audit.evidence(rows,late,self.look)["confirmedAtPrespecifiedAlpha"])

    @unittest.skipUnless(torch.cuda.is_available(),"requires a temporary CUDA test checkpoint")
    def test_frozen_worker_records_both_seats_and_resumes_missing_terminal_game(self):
        now=time.time()
        # Private, smaller test plan. The public CLI has fixed 768-pair looks.
        plan={**self.plan,"endsUnix":now+240,"pairsPerLook":1}
        audit.publish(self.run/audit.AUDIT/"plan.json",plan)
        subprocess.run(["node","--input-type=module","-e",'''
          import {trainingPool} from "./scripts/dual-history-rollout.mjs";
          import {gzipSync} from "node:zlib"; import {writeFileSync} from "node:fs";
          import {createHash} from "node:crypto"; const h=s=>createHash("sha256").update(s).digest("hex");
          const p=trainingPool("duel"),decks=p.decks.slice(0,4);
          writeFileSync(process.argv[1],gzipSync(JSON.stringify({...p,decks,poolHash:h(decks.map(d=>d.id).join("\\n")),
            deckOrderHash:h(JSON.stringify(decks.map(d=>[d.id,Object.keys(d.cards)])))})));''',
          str(self.run/"pools/duel-pool.json.gz")],cwd=audit.ROOT,check=True,capture_output=True)
        with gzip.open(self.run/"pools/duel-pool.json.gz","rb") as f:self.pool=json.load(f)
        inc=initial_policy("duel",audit.ROOT/"data/training/karoo-counterfactual-20261202/baseline.json.gz",device="cpu")
        save_policy(inc,self.inc)
        challenger=copy.deepcopy(inc)
        with torch.no_grad():challenger.base[4].weight.mul_(-1)
        file=self.run/"candidate.pt";save_policy(challenger,file)
        self.epoch(10,self.look["atUnix"]+2,file.read_bytes())
        audit.pin(self.run,plan,self.look,now)
        folder=self.run/audit.AUDIT/"minute-90"
        cmd=[sys.executable,str(folder/"implementation/scripts/dual_history_small_gains.py"),"--pinned-look",str(folder)]
        subprocess.run(cmd,check=True,capture_output=True,timeout=75)
        result=audit.read(folder/"results.json")
        self.assertEqual(result["metrics"]["pairs"],1)
        files=sorted((folder/"games").glob("*.json.gz"))
        self.assertEqual(len(files),2)
        stamp=files[0].stat().st_mtime_ns
        with gzip.open(files[1],"rb") as f:expected=json.load(f)
        files[1].unlink();(folder/"results.json").unlink()
        subprocess.run(cmd,check=True,capture_output=True,timeout=75)
        self.assertEqual(files[0].stat().st_mtime_ns,stamp)
        with gzip.open(files[1],"rb") as f:self.assertEqual(json.load(f),expected)
        self.assertEqual(audit.read(folder/"results.json")["metrics"],result["metrics"])


if __name__=="__main__":
    unittest.main()
