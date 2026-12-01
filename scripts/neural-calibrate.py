"""Measure end-to-end rollout throughput locally before choosing a worker budget."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time


def run():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model",type=Path,default=Path("data/neural/localopaimodelv0/model.json"))
    p.add_argument("--games",type=int,default=48)
    p.add_argument("--workers",default="2,4,6,8,12,16")
    p.add_argument("--output",type=Path,default=Path("runtime/training/hardware-profile.json"))
    args=p.parse_args()
    counts=sorted({int(k) for k in args.workers.split(",") if 1<=int(k)<=min(args.games,os.cpu_count() or 1)})
    if not counts:p.error("Need at least one supported worker count")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    runs=[]
    references={}
    with tempfile.TemporaryDirectory(prefix="neural-calibration-",dir=args.output.parent) as tmp:
        jobs=[(w,args.games) for w in counts]
        for index,(w,games) in enumerate(jobs):
            dest=Path(tmp)/f"{w}-{games}.jsonl"
            start=time.perf_counter()
            subprocess.run(["node","scripts/neural-rl-collect.mjs",str(args.model),str(dest),"throughput-independent-01",
                            str(games),str(w),".8","--self-play"],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            seconds=time.perf_counter()-start
            manifest=json.loads(Path(str(dest)+".meta.json").read_bytes())
            # Worker count changes row order across shards. Verify per-deal content.
            hashes={}
            with dest.open("rb") as f:
                for line in f:
                    # Rows serialize game number first.
                    game=int(line.partition(b",")[0].split(b":")[1])
                    hashes.setdefault(game,hashlib.sha256()).update(line)
            signature=sorted((g,v.hexdigest()) for g,v in hashes.items())
            if len(signature)!=games or (games in references and signature!=references[games]):
                raise ValueError("Training records changed across worker counts")
            references[games]=signature
            record={"workers":w,"games":games,"seconds":seconds,"gamesPerHour":3600*games/seconds,
                    "decisionsPerSecond":manifest["decisions"]/seconds,"bytesPerGame":dest.stat().st_size/games}
            runs.append(record)
            print(json.dumps(record),flush=True)
            if index+1==len(counts):
                finalists=sorted(runs,key=lambda x:-x["gamesPerHour"])[:2]
                jobs.extend((x["workers"],games*3) for x in finalists)
    sustained=sorted((x for x in runs if x["games"]==args.games*3),key=lambda x:x["workers"])
    peak=max(x["gamesPerHour"] for x in sustained)
    # Prefer the smallest allocation within five percent of observed peak throughput.
    selected=next(x for x in sustained if x["gamesPerHour"]>=.95*peak)
    profile={"host":platform.node(),"logicalCPUs":os.cpu_count(),"recommendedWorkers":selected["workers"],
             "verifiedIdenticalDeals":args.games*3,"runs":runs,"modelSha":manifest["modelSha"],
             "includesWorkerStartup":True,"includesTraining":False}
    output=args.output.with_suffix(".tmp")
    output.write_text(json.dumps(profile,indent=2)+"\n")
    output.replace(args.output)


if __name__=="__main__":run()
