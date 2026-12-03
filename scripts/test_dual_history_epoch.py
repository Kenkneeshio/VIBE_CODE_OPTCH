"""Exercise epoch journaling, candidate reuse and both checkpoint registries on disk."""
import gzip
import importlib.util
import json
import tempfile
import threading
import time
import unittest
from dataclasses import asdict, dataclass
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


spec=importlib.util.spec_from_file_location("dual_history_training",Path(__file__).with_name("dual-history-training.py"))
training=importlib.util.module_from_spec(spec)
spec.loader.exec_module(training)


class PowerLoss(Exception):
    pass


@dataclass
class Policy:
    label: str = "founder"
    training_steps: int = 0
    buddy_target_prior: object = None


class Rules:
    def __init__(self,*args):pass
    def request(self,message):
        return {"decks":[{"id":str(i)} for i in range(8)],"poolHash":"epoch-test",
                "cards":50,"leaders":2,"rulesVersion":"rules-fixture","encoder":"encoder-fixture"}
    def close(self):pass


class EpochTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.folder=self.root/"run"/"duel"
        self.args=SimpleNamespace(storage=self.root/"registry",baseline="fixture",fresh=False,pods=1,
                                  max_workers=1,max_pods=1,pairs=6)
        self.run={"runId":"epoch-fixture","endsUnix":time.time()+300,"sessions":[{"commit":"fixture"}]}
        self.fits=[]
        self.favor=False
        self.stop_before_screen=False
        def fit(champ,games,*,starting_candidate=None,**settings):
            self.fits.append((champ.label,starting_candidate.label if starting_candidate else None))
            starting=starting_candidate or champ
            new=Policy("candidate-"+str(len(self.fits)),starting.training_steps+5)
            return new,{"updates":5,"interrupted":False,"validationApproxKL":.002}
        patches={
            "RulesWorker":Rules,
            "initial_policy":lambda *args,**kwargs:Policy(),
            "policy_info":lambda p:{"schema":"fixture"},
            "load_policy":lambda path,lane:Policy(**json.loads(Path(path).read_bytes())),
            "save_policy":lambda p,path:Path(path).write_text(json.dumps(asdict(p)),encoding="utf8"),
            "fit_candidate":fit,
        }
        for name,replacement in patches.items():
            p=patch.object(training,name,replacement);p.start();self.addCleanup(p.stop)

    def open_lane(self):
        state={"workers":1,"inFlight":4}
        dash=training.Dashboard(self.root/"run"/"status.json",self.run,{"duel":state},None)
        lane=training.Lane("duel",self.folder,self.run,dash,None,threading.Event(),self.args)
        lane.init()
        def play(games,path,candidate=None):
            if candidate and self.stop_before_screen:
                self.stop_before_screen=False
                raise PowerLoss("after saved fit and before first arena result")
            path.mkdir(parents=True,exist_ok=True)
            rows=[]
            for game in games:
                file=path/(game["id"]+".json.gz")
                if file.exists():
                    with gzip.open(file,"rt",encoding="utf8") as f: archived=json.load(f)
                else:
                    winner=game["candidateSide"] if candidate and self.favor else "p1"
                    archived={**game,"winner":winner,"decisions":[] if candidate else [{"seat":"p1"},{"seat":"p2"}],
                              "moves":2,"trace":[{},{}]}
                    training.record(file,archived)
                    lane.progress({"decisions":len(archived["decisions"])},candidate is not None)
                rows.append({**game,"path":str(file),"decisions":len(archived["decisions"]),"winner":archived["winner"]})
            return rows
        lane.play=play
        return lane

    def test_unbeaten_founder_is_retained_across_run_ids(self):
        incumbent=self.open_lane().pointer
        self.assertEqual(training.read(self.args.storage/"champions/duel.json"),incumbent)
        self.folder=self.root/"next-campaign"/"duel"
        with patch.object(training,"initial_policy",side_effect=AssertionError("expected the retained checkpoint")):
            next_lane=self.open_lane()
        self.assertEqual(next_lane.pointer,incumbent)
        self.assertEqual(training.digest(self.folder/"founder.pt"),incumbent["sha256"])

    def test_fit_restore_then_next_epoch_promotes_continued_learner(self):
        lane=self.open_lane()
        original=lane.pointer.copy()
        self.stop_before_screen=True
        with self.assertRaises(PowerLoss):
            lane.epoch(1,1)
        first=self.folder/"epoch-0001/attempt-1"
        journal=training.read(first/"epoch.json")
        self.assertEqual(journal["status"],"evaluating")
        self.assertEqual(journal["candidateSha256"],training.digest(first/"candidate.pt"))
        self.assertEqual(self.fits,[("founder",None)])

        restored=self.open_lane()
        restored.epoch(1,1)
        self.assertEqual(self.fits,[("founder",None)])
        self.assertEqual(restored.pointer,original)
        self.assertEqual(restored.state["completedEpochs"],1)
        self.assertEqual(restored.state["firstPod"],1)
        self.assertEqual(training.read(self.folder/"learner.json")["sha256"],journal["candidateSha256"])

        next_lane=self.open_lane()
        self.assertEqual(next_lane.learner.label,"candidate-1")
        self.favor=True
        next_lane.epoch(2,1)
        self.assertEqual(self.fits,[("founder",None),("founder","candidate-1")])
        second=training.read(self.folder/"epoch-0002/attempt-1/epoch.json")
        self.assertTrue(second["summary"]["promoted"])
        self.assertEqual(second["champion"],original)
        self.assertEqual(next_lane.pointer["sha256"],second["candidateSha256"])
        self.assertEqual(training.read(self.folder/"champion.json"),next_lane.pointer)
        self.assertEqual(training.read(self.args.storage/"champions/duel.json"),next_lane.pointer)
        self.assertFalse((self.folder/"learner.json").exists())
        final=self.open_lane()
        self.assertEqual((final.champ.label,final.champ.training_steps),("candidate-2",10))
        self.assertEqual((final.state["completedEpochs"],final.state["firstPod"],final.state["promotions"]),(2,2,1))
        self.assertEqual((final.state["games"],final.state["arenaGames"]),(48,36))
        self.assertEqual([r["epoch"] for r in final.state["history"]],[1,2])

    def test_promotion_is_recoverable_after_registry_write_interruption(self):
        lane=self.open_lane()
        founder=lane.pointer.copy()
        self.favor=True
        real_write=training.write
        own=self.folder/"champion.json"
        def interrupt_write(path,data):
            if path==own and data["sha256"]!=founder["sha256"]:
                raise PowerLoss("interrupted publication of promotion")
            real_write(path,data)
        with patch.object(training,"write",interrupt_write),self.assertRaises(PowerLoss):
            lane.epoch(1,1)
        first=self.folder/"epoch-0001/attempt-1"
        self.assertEqual(training.read(own),founder)
        self.assertEqual(training.read(first/"epoch.json")["status"],"complete")
        restored=self.open_lane()
        self.assertEqual(restored.state["completedEpochs"],1)
        self.assertEqual(restored.pointer["sha256"],training.digest(first/"candidate.pt"))
        self.assertEqual(restored.champ.label,"candidate-1")
        self.assertEqual(training.read(self.args.storage/"champions/duel.json"),restored.pointer)
        self.assertEqual(restored.pointer,training.read(own))
        self.assertEqual(self.fits,[("founder",None)])
        self.favor=False
        restored.epoch(2,1)
        self.assertEqual(self.fits,[("founder",None),("candidate-1",None)])
        self.assertEqual(restored.state["completedEpochs"],2)


if __name__=="__main__":
    unittest.main()
