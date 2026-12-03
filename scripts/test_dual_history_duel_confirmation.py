import gzip
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import dual_history_duel_confirmation as gate


class ConfirmationTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);self.run=Path(temp.name)
        pairs=patch.object(gate,"PAIRS",8);pairs.start();self.addCleanup(pairs.stop)
        self.src=self.run/gate.AUDIT/"minute-180"
        self.src.mkdir(parents=True)
        run={"runId":"fixture","endsUnix":time.time()+3500}
        gate.publish(self.run/"run.json",run)
        look={"minutes":180,"seed":"prescheduled-fixture","atUnix":time.time()-60}
        audit={**run,"registeredAtUnix":time.time()-120,"looks":[look],"pairsPerLook":8,"oneSidedAlphaPerLook":.0125}
        gate.publish(self.src.parent/"plan.json",audit)
        pin={"planSHA256":gate.signature(audit),"look":look,"epoch":21,"attempt":1,"deckCount":3,"rulesVersion":"fixture-rules",
             "encoder":"fixture-observations","poolHash":"pool-h","deckOrderHash":"order-h","trainingRevision":"test"}
        for role in ("incumbent","challenger"):
            f=self.src/(role+".pt");f.write_bytes(role.encode())
            pin[role]={"file":f.name,"sha256":gate.sha(f),"version":role}
        gate.publish(self.run/"duel/champion.json",{"path":str(self.src/"incumbent.pt"),"sha256":pin["incumbent"]["sha256"]})
        pool=self.src/"pools/duel-pool.json.gz";pool.parent.mkdir()
        with gzip.open(pool,"wb") as f:f.write(b'{"decks":[1,2,3]}')
        pin["poolGzipSHA256"]=gate.sha(pool);pin["poolManifestSHA256"]="pool-bytes"
        name="scripts/frozen.py";src=self.src/"implementation"/name
        src.parent.mkdir(parents=True);src.write_bytes(b"# fake inference fixture")
        pin["runtime"]={name:gate.sha(src)}
        gate.publish(self.src/"pin.json",pin)
        self.make_games(self.src,True)

    def make_games(self,folder,win):
        p=gate.read(folder/"pin.json")
        schedule=gate.unseen_deals(p["deckCount"],p["look"],8)
        identity={"pinSHA256":gate.sha(folder/"pin.json"),"scheduleSHA256":gate.signature(schedule),"games":16}
        gate.publish(folder/"schedule.json",{"identity":identity,"games":schedule})
        trace_dir=folder/"games";trace_dir.mkdir(exist_ok=True)
        index={};outcomes=[]
        for g in schedule:
            winner=g["candidateSide"] if win else "p1"
            game={**g,"winner":winner,"format":"duel","encoder":p["encoder"],"rulesVersion":p["rulesVersion"],
                  "poolHash":p["poolHash"],"deckOrderHash":p["deckOrderHash"],"moves":1,"decisions":[],
                  "trace":[{"revision":0,"seat":"p1","choice":0,"legal":1,"command":{"type":"PASS"}}]}
            file=trace_dir/(g["id"]+".json.gz")
            with gzip.open(file,"wb") as f:f.write(json.dumps(game).encode())
            index[file.name]=gate.sha(file);outcomes.append((g,winner))
        gate.publish(folder/"traces.json",index)
        a=gate.exact_counts(outcomes)
        metrics={"games":a["games"],"pairs":a["pairs"],"wins":a["wins"],"losses":a["losses"],"draws":a["draws"],
                 "pairedWins":a["pairWins"],"pairedLosses":a["pairLosses"],"pairedTies":a["pairSplits"],
                 "scoreRate":a["score"],"challengerOneSidedP":a["pairedOneSidedP"],"confirmedAtPrespecifiedAlpha":win}
        gate.publish(folder/"results.json",{"status":"complete",**identity,"metrics":metrics,
                     "traceIndexSHA256":gate.sha(folder/"traces.json"),"finishedAtUTC":gate.utc(time.time())})

    def test_exact_pin_dedicated_deals_and_two_registry_states(self):
        folder=gate.register(self.run)
        prior=gate.read(self.src/"schedule.json")["games"]
        new=gate.read(folder/"schedule.json")["games"]
        self.assertTrue({g["seed"] for g in prior}.isdisjoint(g["seed"] for g in new))
        plan=gate.sha(folder.parent/"plan.json")
        self.assertEqual(gate.register(self.run),folder)
        self.assertEqual(gate.sha(folder.parent/"plan.json"),plan)
        self.assertFalse((folder.parent/"receipt.json").exists())
        with self.assertRaises(FileNotFoundError):gate.receipt_data(self.run,True)
        self.make_games(folder,True)
        receipt=gate.receipt_data(self.run,True);gate.publish(folder.parent/"receipt.json",receipt)
        self.assertTrue(receipt["qualified"]);self.assertEqual(receipt["pairedOneSidedP"],1/256)
        self.assertEqual(gate.verify_receipt(self.run),receipt)
        gate.publish(self.run/"duel/champion.json",{"path":str(folder/"challenger.pt"),"sha256":receipt["challengerSHA256"]})
        with self.assertRaisesRegex(ValueError,"incumbent"):gate.verify_receipt(self.run)
        self.assertEqual(gate.verify_receipt(self.run,False),receipt)

    def test_independent_confirmation_can_fail_despite_passing_audit(self):
        folder=gate.register(self.run);self.make_games(folder,False)
        receipt=gate.receipt_data(self.run,True)
        self.assertEqual((receipt["score"],receipt["pairSplits"],receipt["pairedOneSidedP"]),(.5,8,1.))
        self.assertFalse(receipt["qualified"])
        trace=next((folder/"games").glob("*.gz"));trace.write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError,"bytes differ"):gate.receipt_data(self.run,True)

    def test_reject_stale_parent_wrong_prior_and_deadline(self):
        real=gate.read(self.run/"duel/champion.json")
        gate.publish(self.run/"duel/champion.json",{**real,"sha256":"different"})
        with self.assertRaisesRegex(ValueError,"incumbent"):gate.register(self.run)
        gate.publish(self.run/"duel/champion.json",real)
        self.make_games(self.src,False)
        with self.assertRaisesRegex(ValueError,"threshold"):gate.register(self.run)
        run=gate.read(self.run/"run.json");run["endsUnix"]=time.time()-1
        gate.publish(self.run/"run.json",run)
        with self.assertRaises(TimeoutError):gate.register(self.run)


if __name__=="__main__":unittest.main()
