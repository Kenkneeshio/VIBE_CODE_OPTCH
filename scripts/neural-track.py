"""Local PPO track with persistent trajectory captures and fixed-duration training."""
import argparse
import datetime as dt
import hashlib
import gzip
import json
import math
import os
import platform
import subprocess
import sys
import time
from pathlib import Path


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def store(path, obj):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj,indent=2)+"\n")
    tmp.replace(path)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    p.add_argument("--opponent",choices=("self","engine"),required=True)
    p.add_argument("--minutes",type=float,default=60)
    p.add_argument("--games",type=int,default=320)
    p.add_argument("--workers",type=int,default=0,help="Zero reads the measured hardware profile")
    p.add_argument("--parallel-tracks",type=int,default=1,help="Share the total rollout worker budget across this many simultaneous tracks")
    p.add_argument("--seed",required=True)
    p.add_argument("--benchmark",required=True)
    p.add_argument("--external-first",action="store_true",help="First collector was already launched")
    a=p.parse_args()
    if a.parallel_tracks<1:p.error("Invalid track count")
    if a.workers==0:
        config=Path("runtime/training/hardware-profile.json")
        total=4
        if config.exists():
            measured=read(config)
            if measured.get("host")==platform.node() and measured.get("logicalCPUs")==os.cpu_count():
                total=int(measured["recommendedWorkers"])
        a.workers=max(1,min(a.games,total//a.parallel_tracks))
    if not (math.isfinite(a.minutes) and 0<a.minutes and 2<=a.games and 1<=a.workers<=a.games):p.error("Invalid limits")
    root=a.root
    if not a.external_first:
        root.mkdir(parents=True,exist_ok=False)
        (root/"start").mkdir()
        (root/"start/model.json").write_bytes(gzip.decompress(Path("data/neural/localopaimodelv0/model.json.gz").read_bytes()))
        (root/"start-time.txt").write_text(dt.datetime.now().astimezone().isoformat())
    start=dt.datetime.fromisoformat((root/"start-time.txt").read_text(encoding="utf-8-sig").strip()).timestamp()
    end=start+a.minutes*60
    initial=root/"start"
    digest=lambda b:hashlib.sha256(b).hexdigest()
    frozen=digest(Path("data/local-action-policy.json").read_bytes())
    status={"opponent":a.opponent,"encoder":"roger-public-v2","workers":a.workers,"started":start,"deadline":end,
            "engineSha":frozen,"initialSha":digest((initial/"model.json").read_bytes()),"rounds":[]}
    def record():
        store(root/"status.json",status)
    def run(cmd,log,cutoff):
        if digest(Path("data/local-action-policy.json").read_bytes())!=frozen:raise ValueError("Engine changed")
        remaining=cutoff-time.time()
        if remaining<=0:raise subprocess.TimeoutExpired(cmd,0)
        with log.open("w",encoding="utf-8") as stream:
            subprocess.run(list(map(str,cmd)),stdout=stream,stderr=subprocess.STDOUT,check=True,timeout=remaining)
    def evaluate(folder,tag,pairs,cutoff):
        run(["node","scripts/neural-evaluate.mjs",folder,pairs,tag,"independent"],folder/(tag+".log"),cutoff)
        return read(folder/("paired-"+tag+".json"))
    best=initial
    latest=initial
    dev=a.benchmark+"-dev"
    holdout=a.benchmark+"-holdout"
    seen={}
    try:
        status["phase"]="training";record()
        baseline=evaluate(initial,dev,24,end)
        seen[baseline["modelSha256"]]=best_score=baseline["modelWins"]
        for i in range(1,10000):
            # Stop starting new acquisitions if the observed last round will exceed the budget.
            duration=status["rounds"][-1]["seconds"] if status["rounds"] else 0
            if end-time.time()<max(12,duration*.75):
                break
            folder=root/("r%03d"%i)
            folder.mkdir(exist_ok=True)
            data=folder/"games.jsonl"
            manifest=Path(str(data)+".meta.json")
            begin=time.time()
            status.update(current=i,phase="collect");record()
            if i==1 and a.external_first:
                while not manifest.exists():
                    if time.time()>end:raise TimeoutError("First capture did not finish")
                    time.sleep(1)
            else:
                cmd=["node","scripts/neural-rl-collect.mjs",latest/"model.json",data,
                     a.seed+"-"+str(i),a.games,a.workers,(.8,.65,.95)[(i-1)%3]]
                if a.opponent=="self":cmd.append("--self-play")
                run(cmd,folder/"collect.log",end)
            meta=read(manifest)
            if meta["engineSha"]!=frozen or meta["modelSha"]!=digest((latest/"model.json").read_bytes()):raise ValueError("Provenance mismatch")
            if (meta["trainingOpponent"]=="same-neural-checkpoint")!=(a.opponent=="self"):raise ValueError("Wrong opponent")
            status["phase"]="fit";record()
            run([sys.executable,"scripts/neural-ppo.py",latest/"model.json",data,folder,"--device","cuda","--epochs",6],folder/"fit.log",end)
            sha=digest((folder/"model.json").read_bytes())
            fit=read(folder/"ppo-metrics.json")
            if sha not in seen:
                result=evaluate(folder,dev,24,end)
                if result["unfinished"]:raise ValueError("Unfinished development match")
                seen[sha]=result["modelWins"]
            score=seen[sha]
            if score>best_score:
                best,best_score=folder,score
            latest=folder
            row={"round":i,"seconds":time.time()-begin,"games":meta["games"],"moves":meta["moves"],"decisions":meta["decisions"],
                 "rolloutWins":meta["studentWins"],"datasetSha":meta["dataSha256"],"sha":sha,"selectedEpoch":fit["bestEpoch"],
                 "developmentWins":score,"developmentGames":48}
            status["rounds"].append(row)
            status.update(best=best.name,bestDevelopmentWins=best_score);record()
    except subprocess.TimeoutExpired:
        status["interrupted"]=status.get("current")
    if best==initial:
        # Evaluate a genuinely trained checkpoint even when the incumbent won development.
        candidates=[r for r in status["rounds"] if r["sha"]!=status["initialSha"]]
        if candidates:
            choice=max(candidates,key=lambda r:r["developmentWins"])
            best=root/("r%03d"%choice["round"])
            status["bestDevelopmentWins"]=choice["developmentWins"]
    status.update(phase="evaluation",trainingStopped=time.time(),best=best.name);record()
    # The independent benchmark is read once after the training track has frozen its selection.
    final=evaluate(best,holdout,128,time.time()+1200)
    status.update(phase="finished",final=final,ended=time.time());record()


if __name__=="__main__":
    main()
