"""Deterministic scheduling checks for finite batches with uneven game lengths."""
import gzip
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from dual_history_rollouts import run_games,TimeLimit


class VaryingLengthWorker:
    name="duel"
    def __init__(self,lengths):
        self.lengths=lengths
        self.active={}
        self.starts=[]
        self.versions=[]
    def request(self,req):
        start=req["op"]=="start"
        rows=req["games"] if start else req["choices"]
        if start:
            self.starts.append((list(self.active),[r["id"] for r in rows]))
            self.versions.append(req["policyMenuVersion"])
        views,done=[],[]
        for r in rows:
            id=r["id"]
            if start:
                assert id not in self.active
                self.active[id]=0
            else:
                assert self.active[id]==r["revision"]
                self.active[id]+=1
            rev=self.active[id]
            if rev==self.lengths[id]:
                done.append(dict(id=id,winner="p1",moves=rev,trace=[],policyMenuVersion=self.versions[-1]))
                del self.active[id]
            else:
                views.append(dict(id=id,seat="p1",revision=rev,actions=2))
        return dict(done=done,views=views)


class Broker:
    def score(self,model,views,temp,greedy):
        return [dict(index=0,logp=-.693,value=0.) for _ in views]


class RefillTest(unittest.TestCase):
    def test_refill_before_slowest_finishes_and_resume_existing_games(self):
        lens={"slow":7,"short":2,"third":1,"fourth":3,"immediate":0}
        games=[dict(id=k,group="tournament-A",seed=k,deckIndices=[1,2],first="p1") for k in lens]
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            cb=[]
            def run(worker):
                return run_games([worker],2,games,1,None,Broker(),d,time.time()+60,threading.Event(),cb.append)
            worker=VaryingLengthWorker(lens)
            out=run(worker)
            self.assertEqual(set(worker.versions),{2})
            self.assertEqual(worker.starts[0],([],["slow","short"]))
            self.assertIn((["slow"],["third"]),worker.starts)
            self.assertIn((["slow"],["fourth"]),worker.starts)
            self.assertEqual(len(out),len(cb))
            for row in out:
                with gzip.open(row["path"]) as f:data=json.load(f)
                self.assertEqual(row["group"],"tournament-A")
                self.assertEqual(row["moves"],lens[row["id"]])
                self.assertEqual([v["revision"] for v in data["decisions"]],list(range(row["moves"])))
            saved_count=len(cb)
            (d/"third.json.gz").unlink()
            resume=VaryingLengthWorker(lens)
            self.assertEqual(out,run(resume))
            self.assertEqual(resume.starts,[([],["third"])])
            self.assertEqual(len(cb),saved_count+1)

    def test_distribute_initial_games_evenly_and_honor_time_cutoff(self):
        lens={str(i):3 for i in range(5)}
        games=[dict(id=k,group="B",seed=k,first="p1",deckIndices=[1,2]) for k in lens]
        with tempfile.TemporaryDirectory() as tmp:
            workers=[VaryingLengthWorker(lens),VaryingLengthWorker(lens)]
            out=run_games(workers,8,games,1,None,Broker(),Path(tmp),time.time()+60,threading.Event(),lambda _:None)
            self.assertEqual(len(out),5)
            self.assertEqual([len(w.starts[0][1]) for w in workers],[3,2])
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(TimeLimit):
                run_games(workers,2,games,1,None,Broker(),Path(tmp),0,threading.Event(),lambda _:None)
            self.assertFalse(list(Path(tmp).glob("*.gz")))

    def test_resume_of_a_legacy_arena_pins_remaining_halves_to_original_menu(self):
        specs=[dict(id=f"half-{i}",seed="same-deal",first="p1",deckIndices=[1,2],
                    candidateSide="p1" if i==0 else "p2") for i in range(2)]
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)
            with gzip.open(out/"half-0.json.gz","wt") as stream:
                json.dump({**specs[0],"winner":"p1","moves":1,"decisions":[]},stream)
            worker=VaryingLengthWorker({"half-1":1})
            run_games([worker],1,specs,1,2,Broker(),out,time.time()+60,threading.Event(),lambda _:None)
            self.assertEqual(worker.versions,[0])
            with gzip.open(out/"half-1.json.gz") as stream: changed=json.load(stream)
            changed["policyMenuVersion"]=1
            with gzip.open(out/"half-1.json.gz","wt") as stream:json.dump(changed,stream)
            with self.assertRaisesRegex(ValueError,"conflicting"):
                run_games([worker],1,specs,1,2,Broker(),out,time.time()+60,threading.Event(),lambda _:None)
            # Version 1 also remains a valid fixed menu after a v2 upgrade.
            (out/"half-0.json.gz").unlink()
            worker=VaryingLengthWorker({"half-0":1})
            run_games([worker],1,specs,1,2,Broker(),out,time.time()+60,threading.Event(),lambda _:None)
            self.assertEqual(worker.versions,[1])


if __name__=="__main__":
    unittest.main()
