"""Bounded, offline Buddy learning-rate experiment. Never edits the champion registry."""
import json
import gzip
import os
import shutil
import threading
import time
from pathlib import Path

import torch

from dual_history_final import ROOT,paired_summary,read,sha,write
from dual_history_rollouts import Inference,RulesWorker,arena,run_games,stable_seed
from history_policy import _decode,choose_batch,fit_candidate,load_policy,save_policy


def experiment(run,folder,until):
    folder.mkdir(parents=True,exist_ok=False)
    torch.set_num_threads(1);torch.set_num_interop_threads(1)
    lane=run/"buddy"
    pointer=read(lane/"champion.json")
    cp=Path(pointer["path"])
    if sha(cp)!=pointer["sha256"]:raise ValueError("Champion lineage mismatch")
    epochs=(281,301)
    plan={"founder":pointer,"epochs":epochs,"selection":"First full pod in the first and midpoint epochs of the frozen last-40 window, 281–320. No filtering by results.",
          "learningRates":[.00032,.00008],"epochsPerFit":2,"minibatch":128,"pairCountPerArm":24,
          "arenaAgainstParent":"Same 24 held-out paired deals within a fold for high vs parent and low vs parent.",
          "directArena":"Different 24 held-out paired deals per fold for low vs high, paired exact direction on low.",
          "headToHeadPrimary":"Pool the two predeclared direct comparisons (48 unseen paired deals).",
          "minutesCap":8,"workers":1,"cache":"Both candidates fitted from exactly the same calibrated incumbent. No continued challenger."}
    write(folder/"plan.json",plan)
    pools=folder/"pools";pools.mkdir();shutil.copyfile(run/"pools/buddy-pool.json.gz",pools/"buddy-pool.json.gz")
    work=folder/"worker";work.mkdir()
    worker=RulesWorker(ROOT,work,"buddy",0)
    broker=Inference(choose_batch,77713)
    report=[];together=[];same={"high-parent":[],"low-parent":[]}
    try:
        pool=worker.request({"op":"pool","format":"buddy"})
        parent=load_policy(cp,"buddy")
        for i,epoch in enumerate(epochs):
            stage=lane/f"epoch-{epoch:04}"/"attempt-1"
            info=read(stage/"epoch.json")
            if info["status"]!="complete" or info["champion"]["sha256"]!=pointer["sha256"]:raise ValueError("Wrong archived parent")
            paths=sorted((stage/"selfplay").glob("*.json.gz"))[:24]
            if len({p.stem.split("-s")[0] for p in paths})!=1 or len(paths)!=24:raise ValueError("Expected a complete 24-game pod")
            data=[json.load(gzip.open(p,"rb")) for p in paths]
            models={}
            metrics={}
            for name,lr in (("high",.00032),("low",.00008)):
                model,stats=fit_candidate(parent,data,seed=stable_seed("buddy-lr-20261203-v1",epoch)%2**31,lr=lr,
                    minibatch=128,passes=2,deadline=time.monotonic()+until-time.time())
                if stats["interrupted"]:raise TimeoutError()
                ck=folder/f"epoch-{epoch}-{name}.pt";save_policy(model,ck)
                stats.update(checkpointSHA256=sha(ck),lr=lr);models[name]=model;metrics[name]=stats
            del data
            unit={"epoch":epoch,"pod":paths[0].name.split("-s")[0],"metrics":metrics,"results":{}}
            print("FIT",epoch,[(n,s["validationApproxKL"]) for n,s in metrics.items()],flush=True)
            for arm,opponent,candidate in (("high-parent",parent,models["high"]),("low-parent",parent,models["low"]),
                                            ("low-high",models["high"],models["low"])):
                key=f"offline-lr-audit/20261203/epoch-{epoch}/"+("direct" if arm=="low-high" else "common-parent")
                games=arena("buddy",len(pool["decks"]),key,"frozen",24)
                rows=run_games([worker],12,games,opponent,candidate,broker,folder/f"epoch-{epoch}"/arm,until,threading.Event(),lambda _:None)
                stats=paired_summary(rows,key)
                unit["results"][arm]=stats
                if arm=="low-high":together.extend(rows)
                else:same[arm].extend(rows)
                print("SCORE",epoch,arm,stats["wins"],stats["losses"],stats["pairWins"],stats["pairLosses"],flush=True)
            report.append(unit)
            write(folder/"results.json",{"folds":report,"primary":paired_summary(together,"direct-combined"),
                  "parentComparisons":{arm:paired_summary(rows,"common-parent") for arm,rows in same.items()},
                  "complete":len(report)==2})
    finally:
        worker.close();broker.close()


def full_batch(run,folder,until):
    """Independent production-sized replication; reuse the exact archived high-rate checkpoint."""
    import gc
    folder.mkdir(parents=True,exist_ok=False)
    torch.set_num_threads(1);torch.set_num_interop_threads(1)
    epoch=289
    lane=run/"buddy"
    stage=lane/f"epoch-{epoch:04}"/"attempt-1"
    info=read(stage/"epoch.json")
    assert info["fit"]["startingOptimizerSteps"]==0 and info["completeGames"]==96 and info["status"]=="complete"
    cp=Path(info["champion"]["path"]);high_path=stage/"candidate.pt"
    assert sha(cp)==info["champion"]["sha256"] and sha(high_path)==info["candidateSha256"]
    parent=load_policy(cp,"buddy");high=load_policy(high_path,"buddy")
    assert abs(high.optimizer_state["param_groups"][1]["lr"]-.00032)<1e-9
    plan={"epoch":epoch,"selection":"Earliest 96-game epoch after 281 with an original incumbent start (zero starting optimizer steps).",
          "parentSHA256":sha(cp),"archivedHighSHA256":sha(high_path),"rulesVersion":info["rulesVersion"],
          "pairsPerArm":24,"priority":["low-high","high-parent","low-parent"],
          "seed":stable_seed(read(run/"run.json")["runId"]+"/buddy",epoch,1)%2**31,
          "predeclaredNewDeals":"offline-lr-production-replication-289/20261203/{direct|common-parent}/arena/frozen",
          "interpretation":"Separate 96-game replication, outside the primary 48 direct pairs."}
    write(folder/"plan.json",plan)
    files=sorted((stage/"selfplay").glob("*.json.gz"))
    assert len(files)==96
    data=[]
    for file in files:
        with gzip.open(file,"rb") as f:game=json.load(f)
        # Avoid keeping both large base64 strings and decoded arrays resident
        # for an entire 96-game batch while production is using RAM.
        for row in game["decisions"]:
            row["base"],row["context"],row["options"]=_decode(row)
            row.pop("features",None);row.pop("codec",None)
        data.append(game)
    low,fit=fit_candidate(parent,data,seed=plan["seed"],minibatch=128,passes=2,lr=.00008,deadline=time.monotonic()+until-time.time())
    if fit["interrupted"]:raise TimeoutError()
    if fit["updates"]!=info["fit"]["updates"] or fit["validationDecisions"]!=info["fit"]["validationDecisions"]:
        raise ValueError("Reconstructed production optimizer examples or batch boundaries differ")
    del data;gc.collect()
    save_policy(low,folder/"low.pt")
    pools=folder/"pools";pools.mkdir();shutil.copyfile(run/"pools/buddy-pool.json.gz",pools/"buddy-pool.json.gz")
    work=folder/"worker";work.mkdir()
    w=RulesWorker(ROOT,work,"buddy",0);b=Inference(choose_batch,89919)
    result={"fit":fit,"archivedHighFit":info["fit"],"arms":{},"complete":False}
    write(folder/"results.json",result)
    try:
        pool=w.request({"op":"pool","format":"buddy"})
        for arm,champ,cand in (("low-high",high,low),("high-parent",parent,high),("low-parent",parent,low)):
            seed="offline-lr-production-replication-289/20261203/"+("direct" if arm=="low-high" else "common-parent")
            games=arena("buddy",len(pool["decks"]),seed,"frozen",24)
            rows=run_games([w],12,games,champ,cand,b,folder/arm,until,threading.Event(),lambda _:None)
            result["arms"][arm]=paired_summary(rows,seed);result["complete"]=len(result["arms"])==3
            write(folder/"results.json",result)
            print("FULL",arm,result["arms"][arm]["wins"],result["arms"][arm]["losses"],flush=True)
    finally:w.close();b.close()


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",type=Path,required=True);parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--stop-at",type=float,required=True)
    parser.add_argument("--full-batch",action="store_true")
    args=parser.parse_args()
    if os.name=="nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x4000)
    (full_batch if args.full_batch else experiment)(args.run,args.out,min(args.stop_at,time.time()+480))
