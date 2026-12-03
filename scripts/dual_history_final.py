"""Evaluate both final format champions on fresh, paired deals against their own founders."""
import argparse
import gzip
import hashlib
import json
import math
import os
import shutil
import subprocess
import threading
import uuid
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch
from filelock import FileLock

from dual_history_rollouts import Inference, RulesWorker, arena, gate, run_games, stable_seed, winning_side
from history_policy import choose_batch, load_policy


ROOT=Path(__file__).resolve().parents[1]
LANES=("duel","buddy")


def read(path):
    return json.loads(path.read_bytes())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fingerprint(data):
    return hashlib.sha256(json.dumps(data,sort_keys=True,separators=(",",":")).encode()).hexdigest()


def write(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temp.write_text(json.dumps(data,indent=2,allow_nan=False)+"\n",encoding="utf8")
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def pointer(value,folder):
    path=Path(value["path"])
    if not path.is_absolute():path=folder/path
    if sha(path)!=value["sha256"]:raise ValueError(f"Checkpoint digest mismatch: {path}")
    return {**value,"path":str(path.resolve())}


def freeze_lane(run,format):
    directory=run/format
    champion=pointer(read(directory/"champion.json"),directory)
    first=sorted((directory/"epoch-0001").glob("attempt-*/epoch.json"))
    if first:
        original=pointer(read(first[0])["champion"],directory)
    else:
        path=directory/"founder.pt"
        original={"path":str(path),"sha256":sha(path),"version":"founder-"+sha(path)[:10]}
    source=run/"pools"/(format+"-pool.json.gz")
    with gzip.open(source,"rb") as f:
        raw=f.read()
    pool=json.loads(raw)
    if pool["format"]!=format or not pool["decks"]:raise ValueError("Invalid frozen deck manifest")
    return {"format":format,"founder":original,"champion":champion,"manifestPath":str(source),
            "manifestSHA256":hashlib.sha256(raw).hexdigest(),"gzipSHA256":sha(source),
            "poolHash":pool["poolHash"],"deckOrderHash":pool.get("deckOrderHash"),"deckCount":len(pool["decks"]),
            "rulesVersion":pool["rulesVersion"],"encoder":pool["encoder"]}


def paired_summary(rows,seed):
    stats=gate(rows)
    grouped=defaultdict(list)
    for row in rows:
        result=winning_side(row["winner"])
        grouped[row["seed"]].append(.5 if result.lower()=="draw" else float(result==row["candidateSide"]))
    score=np.array([sum(pair)/2 for pair in grouped.values()])
    rng=np.random.default_rng(stable_seed("whole-deal-bootstrap",seed))
    # Resample entire deals, keeping both seat assignments together.
    reps=10000
    means=np.empty(reps)
    for start in range(0,reps,256):
        n=min(256,reps-start)
        means[start:start+n]=rng.choice(score,(n,len(score)),replace=True).mean(axis=1)
    neg,pos=stats["pairLosses"],stats["pairWins"]
    n=neg+pos
    other=sum(math.comb(n,k) for k in range(neg,n+1))/2**n
    return {**stats,"pairs":len(grouped),"pairTies":len(grouped)-n,
            "winRate":stats["wins"]/stats["games"],"founderOneSidedP":other,
            "championOneSidedP":stats["pairedOneSidedP"],"twoSidedP":min(1.,2*min(other,stats["pairedOneSidedP"])),
            "pairedScore95Bootstrap":np.quantile(means,[.025,.975]).tolist(),
            "intervalMethod":"Descriptive percentile bootstrap over complete paired deals; draws count one half.",
            "evidenceMethod":"Exact directional sign tests on non-tied paired deals; no interim selection."}


def identical_play(first,second):
    first_bias=(first.buddy_target_prior or {}).get("bias",0.)
    second_bias=(second.buddy_target_prior or {}).get("bias",0.)
    if first_bias!=second_bias:return False
    weights=second.state_dict()
    return all(torch.equal(x,weights[k]) for k,x in first.state_dict().items())


def evaluate_lane(spec,work,seed,pairs,worker_count,broker):
    fmt=spec["format"]
    folder=work/fmt
    folder.mkdir(parents=True,exist_ok=True)
    same=spec["champion"]["sha256"]==spec["founder"]["sha256"]
    founder=current=None
    if not same:
        founder=load_policy(spec["founder"]["path"],fmt,"cpu")
        current=load_policy(spec["champion"]["path"],fmt,"cpu")
        same=identical_play(founder,current)
    if same:
        return {**spec,"status":"identical","complete":True,"plannedPairs":pairs,"gamesPlayed":0,
                "reason":"Founder and final champion have identical inference weights."}
    founder.to("cuda")
    current.to("cuda")
    workers=[]
    try:
        for i in range(worker_count):workers.append(RulesWorker(ROOT,folder,fmt,i))
        info=workers[0].request({"op":"pool","format":fmt})
        for key in ["poolHash","rulesVersion","encoder","deckOrderHash"]:
            if spec.get(key) is not None and info.get(key)!=spec[key]:raise ValueError(f"Worker {key} differs for {fmt}")
        games=arena(fmt,len(info["decks"]),seed+"/"+fmt,"final",pairs)
        results=run_games(workers,12,games,founder,current,broker,folder/"games",float("inf"),threading.Event(),lambda _:None)
        for row in results:
            with gzip.open(row["path"],"rb") as f:actual=json.load(f)
            for key in ["format","poolHash","encoder","rulesVersion"]:
                if actual.get(key)!=spec[key]:raise ValueError(f"Recorded {key} differs from frozen {fmt} manifest")
            if any(row[k]!=actual[k] for k in ("seed","candidateSide","deckIndices","first")):
                raise ValueError("Archived game assignment disagrees with this benchmark")
            if int(actual["moves"])!=len(actual["trace"]):raise ValueError("Incomplete final evaluation trace")
            row.update(firstPlayer=actual["firstPlayer"],deckIds=[info["decks"][i]["id"] for i in row["deckIndices"]])
        stats=paired_summary(results,seed+"/"+fmt)
        if stats["pairs"]!=pairs:raise ValueError("Missing held-out deals")
        return {**spec,"status":"evaluated","complete":True,"plannedPairs":pairs,"gamesPlayed":len(results),
                "scheduleSHA256":fingerprint(games),"metrics":stats,"games":results}
    finally:
        for w in workers:w.close()


def evaluate(run, *, pairs=32, seed="founder-holdout-v1", workers=3, output=None):
    run=Path(run).resolve()
    status=read(run/"status.json")
    if status["status"]!="complete":raise ValueError("The run must finish before freezing final champions")
    if not 1<=pairs<=1024 or not 1<=workers<=16:raise ValueError("Invalid pair or worker count")
    specs=[freeze_lane(run,lane) for lane in LANES]
    key=f"independent-final/{status['runId']}/{seed}"
    source_files=[ROOT/file for file in ("catalog-game.mjs","catalog-policy-menu.mjs","buddy-match.mjs","neural-features.mjs","history-features.mjs",
        "scripts/dual-history-rollout.mjs","scripts/dual_history_rollouts.py","scripts/history_policy.py",
        "scripts/buddy_target_prior.py","scripts/dual_history_final.py")]
    sources={str(p.relative_to(ROOT)).replace("\\","/"):sha(p) for p in source_files}
    commit=subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip()
    manifest={"benchmarkVersion":1,"seed":key,"pairsPerFormat":pairs,"gitCommit":commit,"sourceSHA256":sources,
              "lanes":{s["format"]:{k:s[k] for k in ("poolHash","deckOrderHash","manifestSHA256","rulesVersion","encoder")}
                        | {"founderSHA256":s["founder"]["sha256"],"championSHA256":s["champion"]["sha256"]} for s in specs}}
    identity=fingerprint(manifest)
    work=run/"final-benchmark"/identity
    work.mkdir(parents=True,exist_ok=True)
    with FileLock(str(work/"evaluation.lock"),timeout=0):
        write(work/"manifest.json",manifest)
        pools=work/"pools";pools.mkdir(exist_ok=True)
        for s in specs:
            copied=pools/(s["format"]+"-pool.json.gz")
            shutil.copyfile(s["manifestPath"],copied)
            if sha(copied)!=s["gzipSHA256"]:raise ValueError("Changed frozen file during benchmark setup")
        broker=Inference(choose_batch,stable_seed(key))
        try:
            with ThreadPoolExecutor(max_workers=2) as executor:
                jobs={s["format"]:executor.submit(evaluate_lane,s,work,key,pairs,workers,broker) for s in specs}
                lanes={name:future.result() for name,future in jobs.items()}
        finally:
            broker.close()
        result={"runId":status["runId"],"evaluatedAt":datetime.now(timezone.utc).isoformat(),"complete":True,
                "benchmarkId":identity,"manifestSHA256":sha(work/"manifest.json"),"manifest":str(work/"manifest.json"),
                "seed":key,"pairsPerFormat":pairs,
                "paidCalls":0,"selection":"Final promoted champion against the founder for that format.",
                "assignment":"Same deck lists, fixed deal seed and opening-priority assignment; controllers swap sides.",
                "lanes":lanes}
        write(work/"results.json",result)
        write(Path(output) if output else run/"final-evaluation.json",result)
        return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run",type=Path)
    parser.add_argument("--pairs",type=int,default=32)
    parser.add_argument("--seed",default="founder-holdout-v1")
    parser.add_argument("--workers",type=int,default=3,help="CPU rules workers per format")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    torch.set_num_threads(1)
    result=evaluate(args.run,pairs=args.pairs,seed=args.seed,workers=args.workers,output=args.output)
    for name,row in result["lanes"].items():
        print(name,row["status"],row.get("metrics",{}),flush=True)
