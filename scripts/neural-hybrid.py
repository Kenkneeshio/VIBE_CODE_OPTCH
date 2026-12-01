"""Collect Roger games on CPU while CUDA trains on archived expert and current rollout decisions."""
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import statistics
import subprocess
import sys
import threading
import time
import uuid

import psutil

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT/"runtime/training/hybrid"
PACK = ROOT/"data/neural/localopaimodelv0"
compare = runpy.run_path(str(ROOT/"scripts/neural-compare.py"))["compare"]
blend = runpy.run_path(str(ROOT/"scripts/neural-blend-tracks.py"))["blend"]


def read(path):
    return json.loads(path.read_bytes())


def save(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj,allow_nan=False,indent=2),encoding="utf8")
    tmp.replace(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def monitor(stop, samples, path, jobs, errors):
    psutil.cpu_percent()
    try:
        with path.open("w") as f:
            while not stop.wait(.75):
                result = subprocess.check_output(["nvidia-smi","-i","0",
                    "--query-gpu=utilization.gpu,memory.used,temperature.gpu","--format=csv,noheader,nounits"],
                    text=True,timeout=8)
                gpu,mem,temp = map(int,result.strip().split(","))
                row = dict(at=time.time(),cpu=psutil.cpu_percent(),gpu=gpu,vramMiB=mem,tempC=temp,
                           phases=[name for name,proc in jobs.copy() if proc.poll() is None])
                samples.append(row)
                f.write(json.dumps(row)+"\n")
                f.flush()
    except Exception as exc:
        errors.append(str(exc))


def summary(rows):
    if not rows:
        return {"samples":0}
    return {"samples":len(rows),**{k:round(statistics.mean(r[k] for r in rows),1) for k in ("cpu","gpu")},
            **{"peak"+k[0].upper()+k[1:]:max(r[k] for r in rows) for k in ("cpu","gpu","vramMiB","tempC")}}


def run(args):
    import torch
    if not torch.cuda.is_available() or shutil.which("nvidia-smi") is None:
        raise RuntimeError("CUDA-enabled PyTorch and nvidia-smi required")
    if shutil.disk_usage(STORE.parent).free < (args.games*4+1024)*1024**2:
        raise RuntimeError("Insufficient capture space")
    os.chdir(ROOT)
    rid = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")+"-"+uuid.uuid4().hex[:6]
    folder = STORE/rid
    folder.mkdir(parents=True)
    for name in ("parent","expert","engine","self","local","control","coached"):
        (folder/name).mkdir()
    parent = folder/"parent/model.json"
    parent.write_bytes(gzip.decompress((PACK/"model.json.gz").read_bytes()))
    cpu_count = os.cpu_count() or 1
    workers = min(args.games,max(1,round(cpu_count*args.target/100)))
    jobs, samples, monitor_errors = [], [], []
    stop = threading.Event()
    started = time.time()
    engine_file=ROOT/"data/local-action-policy.json"
    record=dict(id=rid,status="running",started=started,parent=digest(parent),deck="OP13-003 Roger mirror",
                engineSha=digest(engine_file),commit=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(),
                settings=vars(args),gpu=torch.cuda.get_device_name(0),paidCalls=0,promoted=False)
    record["scriptHashes"]={name:digest(ROOT/"scripts"/name) for name in
        ("neural-hybrid.py","neural-astra-replay.mjs","neural-teacher-fit.py","neural-rl-collect.mjs",
         "neural-ppo.py","neural-evaluate.mjs","neural-gpu-scorer.py","neural-coach-queue.mjs","neural-blend-tracks.py")}
    save(folder/"result.json",record)
    watcher = threading.Thread(target=monitor,args=(stop,samples,folder/"hardware.jsonl",jobs,monitor_errors),daemon=True)
    watcher.start()

    def start(name, cmd):
        stream=(folder/(name+".log")).open("w")
        try:
            priority=getattr(subprocess,"BELOW_NORMAL_PRIORITY_CLASS",0) if cmd[0]=="node" else 0
            env={**os.environ,"OPAI_EVAL_PYTHON":sys.executable}
            proc=subprocess.Popen([str(x) for x in cmd],stdout=stream,stderr=subprocess.STDOUT,creationflags=priority,env=env)
        finally:
            stream.close()
        jobs.append((name,proc))
        return proc

    def wait(name,proc):
        code=proc.wait()
        if code:
            tail=(folder/(name+".log")).read_text(errors="replace")[-1100:]
            raise RuntimeError(f"{name} failed ({code})\n{tail}")

    def launch(name,cmd):
        wait(name,start(name,cmd))

    def collect(lane,w):
        path=folder/lane/"games.jsonl"
        name="collect-"+lane
        return start(name,["node","scripts/neural-rl-collect.mjs",parent,path,rid+"/"+lane,args.games,w,.8]+(["--self-play"] if lane=="self" else []))

    def fit(lane):
        return start("fit-"+lane,[sys.executable,"scripts/neural-ppo.py",parent,folder/lane/"games.jsonl",folder/lane,
            "--device","cuda","--epochs",args.epochs])

    bench="hybrid-"+rid
    def evaluate(name):
        return start("bench-"+name,["node","scripts/neural-evaluate.mjs",folder/name,args.pairs,bench,"independent",min(workers,args.pairs),args.eval_device])

    try:
        first=collect("engine",workers)
        archive=folder/"teacher.json"
        launch("replay",["node","scripts/neural-astra-replay.mjs",archive])
        teacher=start("expert-cuda",[sys.executable,"scripts/neural-teacher-fit.py",parent,archive,folder/"expert","--target",args.target])
        wait("collect-engine",first)
        load=summary(samples)
        next_workers=min(cpu_count,args.games,max(1,workers+(1 if load.get("cpu",0)<args.target-3 else -1 if load.get("cpu",0)>args.target+3 else 0)))
        second=collect("self",next_workers)
        wait("expert-cuda",teacher)
        train=fit("engine")
        wait("collect-self",second)
        base=evaluate("parent")
        wait("fit-engine",train)
        train=fit("self")
        wait("bench-parent",base)
        captures=[folder/k/"games.jsonl" for k in ("engine","self")]
        for cap in captures:
            launch("audit-"+cap.parent.name,["node","scripts/neural-verify-rollout.mjs",cap,parent,4])
        launch("coach-queue",["node","scripts/neural-coach-queue.mjs",parent,folder/"coach-queue.json",*captures])
        wait("fit-self",train)
        # All three updates start from exactly the same parameters.
        local=blend(read(folder/"engine/model.json"),read(folder/"self/model.json"))
        save(folder/"local/model.json",local)
        # Match the local update size in the coaching ablation.
        save(folder/"control/model.json",blend(local,read(parent)))
        save(folder/"coached/model.json",blend(local,read(folder/"expert/model.json")))
        for name in ("local","control","coached"):
            wait("bench-"+name,evaluate(name))
        if digest(engine_file)!=record["engineSha"]:
            raise RuntimeError("Engine changed during run")
        results={name:read(folder/name/("paired-"+bench+".json")) for name in ("parent","local","control","coached")}
        for name,res in results.items():
            if res["unfinished"] or res["modelSha256"]!=digest(folder/name/"model.json"):
                raise RuntimeError("Incomplete or mismatched evaluation")
        teacher=read(folder/"expert/teacher-metrics.json")
        queue=read(folder/"coach-queue.json")
        record.update(status="complete",workers=[workers,next_workers],seatSwappedPairs=args.pairs,
            wins={k:r["modelWins"] for k,r in results.items()},hashes={k:r["modelSha256"] for k,r in results.items()},
            gpuScoring={k:r["gpuScoring"] for k,r in results.items() if "gpuScoring" in r},
            localGain=compare(results["parent"],results["local"]),coachedGain=compare(results["parent"],results["coached"]),
            coachingVsLocal=compare(results["local"],results["coached"]),
            teacherAblation=compare(results["control"],results["coached"]),coachQuestions=len(queue["shortlist"]),
            screenedQuestions=queue["screened"],locallyResolved=len(queue["resolvedLocally"]),
            teacherGames=teacher["games"],teacherLabels=teacher["decisions"],teacherEpoch=teacher["selectedEpoch"],
            teacherHeldAccuracy=[teacher["meanHeldGameAccuracy"][i] for i in (0,teacher["selectedEpoch"])],
            captures={cap.parent.name:read(Path(str(cap)+".meta.json")) for cap in captures})
    finally:
        for _,proc in jobs:
            if proc.poll() is None:
                proc.terminate()
                proc.wait()
        stop.set()
        watcher.join()
        record.update(ended=time.time(),hardware=summary(samples),hardwareErrors=monitor_errors,
            overlappingHardware=summary([r for r in samples if any(p.startswith(("fit-","expert-cuda")) for p in r["phases"])
                                        and any(p.startswith(("collect-","bench-")) for p in r["phases"])]),
            bothAtTargetSamples=sum(r["cpu"]>=args.target and r["gpu"]>=args.target for r in samples))
        if record["status"]!="complete":
            record.update(status="failed",error=str(sys.exc_info()[1]))
        save(folder/"result.json",record)
    print(json.dumps({k:record[k] for k in ("id","wins","hardware","overlappingHardware","coachQuestions")}),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--games",type=int,default=160,help="Training games for each of two lanes per run")
    parser.add_argument("--pairs",type=int,default=64)
    parser.add_argument("--epochs",type=int,default=4)
    parser.add_argument("--target",type=int,default=90)
    parser.add_argument("--eval-device",choices=("cpu","cuda"),default="cpu",help="Device for scoring legal moves during match evaluation")
    parser.add_argument("--rounds",type=int,default=1,help="Independent experiments from the deployed incumbent")
    parser.add_argument("--history",action="store_true")
    opts=parser.parse_args()
    if opts.history:
        previous=PACK/"20261130-independent/results.json"
        if previous.exists():
            past=read(previous)["engineReplication"]
            print("Previous frozen Roger checkpoints (independent seat-swapped confirmation)")
            for key in ("baseline","candidate"):
                r=past[key]
                print(r["modelSha256"][:12],r["modelWins"],"wins /",2*r["pairs"],"games against",r["engineVersion"])
        print("UTC run                    Parent  Local  Control  Coached  Games per model  Status")
        published=PACK/"hybrid-history.json"
        runs={r["id"]:r for r in read(published)} if published.exists() else {}
        for file in STORE.glob("*/result.json"):
            r=read(file)
            runs[r["id"]]=r
        for r in sorted(runs.values(),key=lambda run:run["id"]):
            w=r.get("wins",{})
            print(r["id"],*(str(w.get(k,"-")).rjust(6) for k in ("parent","local","control","coached")),str(2*r["settings"]["pairs"]).rjust(16),r["status"])
    else:
        if not (24<=opts.games<=20000 and 1<=opts.pairs<=512 and 1<=opts.target<=95 and 1<=opts.epochs<=32 and opts.rounds>=1):
            parser.error("Invalid run settings")
        STORE.mkdir(exist_ok=True,parents=True)
        for _ in range(opts.rounds):
            run(opts)
