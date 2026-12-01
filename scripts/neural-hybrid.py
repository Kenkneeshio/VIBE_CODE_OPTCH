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
import subprocess
import tempfile
import sys
import threading
import time
import uuid

import psutil

from neural_resources import ResourceController, targets

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT/"runtime/training/hybrid"
PACK = ROOT/"data/neural/localopaimodelv0"
compare = runpy.run_path(str(ROOT/"scripts/neural-compare.py"))["compare"]
blend = runpy.run_path(str(ROOT/"scripts/neural-blend-tracks.py"))["blend"]


def read(path):
    return json.loads(path.read_bytes())


def save(path, obj):
    with tempfile.NamedTemporaryFile(mode="w",dir=path.parent,delete=False,encoding="utf8") as out:
        tmp=Path(out.name)
        try: json.dump(obj,out,allow_nan=False,indent=2)
        except BaseException:
            out.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        for attempt in range(4):
            try:
                tmp.replace(path)
                break
            except PermissionError:
                if attempt==3:raise
                time.sleep(.015)
    finally:
        tmp.unlink(missing_ok=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def monitor(stop, samples, folder, jobs, errors, controller, limits):
    psutil.cpu_percent()
    host=psutil.Process()
    target_path=folder/"targets.json"
    previous_cpu={}
    previous_sample=time.monotonic()
    def error(message):
        if message not in errors:
            errors.append(message)
    with (folder/"hardware.jsonl").open("w") as f:
        while not stop.wait(.75):
            try:
                limits=targets(**read(target_path))
            except (OSError,ValueError,TypeError) as exc:
                error("Invalid live targets: "+str(exc))
            memory=psutil.virtual_memory()
            cpu=psutil.cpu_percent()
            try:
                result=subprocess.check_output(["nvidia-smi","-i","0",
                    "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.current.sm,clocks.current.memory,utilization.memory",
                    "--format=csv,noheader,nounits"],text=True,timeout=4)
                gpu,used,total,temp,watts,core_clock,mem_clock,mem_busy=result.strip().split(",")
                gpu,used,total,temp=map(int,(gpu,used,total,temp))
                try: watts=float(watts)
                except ValueError: watts=None
                gpu_memory_percent=100*used/total
            except (OSError,ValueError,subprocess.SubprocessError) as exc:
                error("Missing GPU sample: "+str(exc))
                gpu=used=temp=watts=total=core_clock=mem_clock=mem_busy=None
                gpu_memory_percent=100
            private=rss=cpu_seconds=0
            now=time.monotonic()
            dt=now-previous_sample
            current_cpu={}
            for process in [host,*host.children(recursive=True)]:
                try:
                    m=process.memory_info()
                    private+=getattr(m,"private",m.rss)
                    rss+=m.rss
                    stamp=process.create_time()
                    key=(process.pid,stamp)
                    t=process.cpu_times()
                    current_cpu[key]=t.user+t.system
                    # Ignore CPU accrued before this run or sample interval.
                    base=previous_cpu.get(key,0 if stamp>=time.time()-dt else current_cpu[key])
                    cpu_seconds+=max(0,current_cpu[key]-base)
                except (psutil.NoSuchProcess,psutil.AccessDenied):
                    continue
            previous_sample=now
            previous_cpu=current_cpu
            ram=100*(1-memory.available/memory.total)
            decision=controller.sample(limits,cpu,ram,gpu if gpu is not None else 100,
                                       gpu_memory_percent,memory.available/2**20)
            # All workers see one coherent decision even as the user edits their targets.
            try: save(folder/"control.json",decision)
            except OSError as exc: error("Control update: "+str(exc))
            row=dict(at=time.time(),cpu=cpu,ram=round(ram,2),ramAvailableMiB=round(memory.available/2**20),
                     trainingPrivateMiB=round(private/2**20),trainingRssMiB=round(rss/2**20),seconds=dt,
                     trainingCpuPercent=round(min(100,cpu_seconds*100/(dt*controller.slots)),1),gpu=gpu,vramMiB=used,tempC=temp,gpuWatts=watts,
                     targets=limits,control=decision,phases=[name for name,proc in jobs.copy() if proc.poll() is None])
            for key,val in (("gpuClockMHz",core_clock),("memoryClockMHz",mem_clock),("memoryBusyPercent",mem_busy),("vramTotalMiB",total)):
                try:row[key]=int(val)
                except (TypeError,ValueError):pass
            samples.append(row)
            f.write(json.dumps(row)+"\n")
            f.flush()


def summary(rows):
    if not rows:
        return {"samples":0}
    result={"samples":len(rows)}
    for key in ("cpu","ram","gpu","vramMiB","tempC","trainingPrivateMiB","trainingRssMiB","trainingCpuPercent","gpuWatts"):
        values=[r[key] for r in rows if r[key] is not None]
        if not values: continue
        result[key]=round(sum(r[key]*r["seconds"] for r in rows if r[key] is not None)/sum(r["seconds"] for r in rows if r[key] is not None),1)
        result["peak"+key[0].upper()+key[1:]]=max(values)
    result["minAvailableMiB"]=min(r["ramAvailableMiB"] for r in rows)
    result["sampledGpuWh"]=round(sum(r["seconds"]*r["gpuWatts"]/3600 for r in rows if r["gpuWatts"] is not None),3)
    result["workerRange"]=[min(r["control"]["workers"] for r in rows),max(r["control"]["workers"] for r in rows)]
    controls=("workers","gpuShare","gpuDuty","inFlight","memoryPressure")
    result["adjustments"]=sum(any(a["control"][k]!=b["control"][k] for k in controls) for a,b in zip(rows,rows[1:]))
    result["withinFivePoints"]={key:sum(r[key] is not None and abs(r[key]-r["targets"][key])<=5 for r in rows)
                                for key in ("cpu","ram","gpu")}
    result["allThreeWithinFivePoints"]=sum(all(r[k] is not None and abs(r[k]-r["targets"][k])<=5
                                             for k in ("cpu","ram","gpu")) for r in rows)
    return result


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
    limits=targets(*(value if value is not None else args.target for value in (args.cpu_target,args.ram_target,args.gpu_target)))
    workers=min(args.games,cpu_count)
    controller=ResourceController(limits,cpu_count)
    memory=psutil.virtual_memory()
    save(folder/"targets.json",limits)
    save(folder/"control.json",controller.sample(limits,psutil.cpu_percent(.1),memory.percent,0,0,memory.available/2**20))
    jobs, samples, monitor_errors = [], [], []
    stop = threading.Event()
    started = time.time()
    engine_file=ROOT/"data/local-action-policy.json"
    record=dict(id=rid,status="running",started=started,parent=digest(parent),deck="OP13-003 Roger mirror",
                engineSha=digest(engine_file),commit=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(),
                supervisorPid=os.getpid(),supervisorCreated=psutil.Process().create_time(),settings=vars(args),initialTargets=limits,gpu=torch.cuda.get_device_name(0),paidCalls=0,promoted=False)
    record["scriptHashes"]={name:digest(ROOT/"scripts"/name) for name in
        ("neural-hybrid.py","neural-astra-replay.mjs","neural-game-corpus.mjs","neural-game-value.py","neural-game-archives.mjs","neural-teacher-fit.py","neural-rl-collect.mjs",
         "neural-ppo.py","neural-evaluate.mjs","neural-gpu-scorer.py","neural-score-service.mjs","neural_resources.py","neural-resource-pool.mjs","neural-coach-queue.mjs","neural-blend-tracks.py")}
    save(folder/"result.json",record)
    watcher = threading.Thread(target=monitor,args=(stop,samples,folder,jobs,monitor_errors,controller,limits),daemon=True)
    watcher.start()

    def start(name, cmd):
        stream=(folder/(name+".log")).open("w")
        try:
            priority=getattr(subprocess,"BELOW_NORMAL_PRIORITY_CLASS",0) if cmd[0]=="node" else 0
            env={**os.environ,"OPAI_EVAL_PYTHON":sys.executable,"OPAI_RESOURCE_CONTROL":str(folder/"control.json"),
                 "OPAI_COLLECT_DEVICE":args.collect_device}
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
            "--device","cuda","--epochs",args.epochs]+prior_args)

    bench="hybrid-"+rid
    def evaluate(name):
        return start("bench-"+name,["node","scripts/neural-evaluate.mjs",folder/name,args.pairs,bench,"independent",min(workers,args.pairs),args.eval_device])

    try:
        first=collect("engine",workers)
        archive=folder/"teacher.json"
        corpus_root=Path(os.getenv("GAME_DATA_DIR","runtime"))
        launch("game-corpus",["node","scripts/neural-game-corpus.mjs",corpus_root,folder/"game-corpus.json"])
        launch("game-value",[sys.executable,"scripts/neural-game-value.py","--root",corpus_root,"--report",folder/"game-value.json"])
        corpus_summary=read(folder/"game-corpus.json")
        value_summary=read(folder/"game-value.json")
        record["simulatorTraining"]={"import":corpus_summary,"value":value_summary}
        prior_args=[]
        if value_summary["status"]=="trained":
            prior=corpus_root/"training"/"live-games"/"value-history"/value_summary["datasetVersion"]/"model.json"
            prior_args=["--simulator-prior",prior]
        launch("replay",["node","scripts/neural-astra-replay.mjs",archive])
        teacher=start("expert-cuda",[sys.executable,"scripts/neural-teacher-fit.py",parent,archive,folder/"expert","--target",min(95,limits["gpu"])])
        wait("collect-engine",first)
        second=collect("self",workers)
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
        record.update(status="complete",maxWorkers=workers,seatSwappedPairs=args.pairs,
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
            finalTargets=samples[-1]["targets"] if samples else limits)
        if record["status"]!="complete":
            record.update(status="failed",error=str(sys.exc_info()[1]))
        save(folder/"result.json",record)
    print(json.dumps({k:record[k] for k in ("id","wins","hardware","overlappingHardware","coachQuestions")}),flush=True)
    return record["finalTargets"]


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--games",type=int,default=160,help="Training games for each of two lanes per run")
    parser.add_argument("--pairs",type=int,default=64)
    parser.add_argument("--epochs",type=int,default=4)
    parser.add_argument("--target",type=int,help="Default target percentage for total machine CPU, usable RAM and GPU activity")
    for resource in ("cpu","ram","gpu"):
        parser.add_argument("--"+resource+"-target",type=int,choices=range(1,101),metavar="1..100")
    parser.add_argument("--collect-device",choices=("cpu","adaptive"),default="adaptive")
    parser.add_argument("--eval-device",choices=("cpu","cuda","adaptive"),default="adaptive",help="Device for scoring legal moves during match evaluation")
    parser.add_argument("--rounds",type=int,default=1,help="Independent experiments from the deployed incumbent")
    parser.add_argument("--history",action="store_true")
    operation=parser.add_mutually_exclusive_group()
    operation.add_argument("--update-run",help="Set targets of a running experiment by ID or latest")
    operation.add_argument("--status-run",help="Show the latest measured resource usage and current targets")
    opts=parser.parse_args()
    operation_run=opts.update_run or opts.status_run
    if operation_run:
        candidates=sorted(STORE.glob("*/result.json"),reverse=True)
        selected=None
        for path in candidates:
            info=read(path)
            if info["status"]!="running" or operation_run not in ("latest",info["id"]):
                continue
            try:
                if psutil.Process(info["supervisorPid"]).create_time()!=info["supervisorCreated"]:continue
            except (psutil.NoSuchProcess,KeyError):
                continue
            selected=path.parent
            break
        if selected is None:parser.error("No matching active adaptive training run")
        current=read(selected/"targets.json")
        if opts.status_run:
            row={}
            try:
                with (selected/"hardware.jsonl").open("rb") as stream:
                    stream.seek(max(0,stream.seek(0,os.SEEK_END)-8192))
                    for line in reversed(stream.read().splitlines()):
                        try: row=json.loads(line); break
                        except ValueError: continue
            except FileNotFoundError:pass
            print(json.dumps(dict(run=selected.name,targets=current,
                  measured={k:row.get(k) for k in ("at","cpu","ram","gpu","trainingPrivateMiB","vramMiB","phases")},
                  control=read(selected/"control.json")),indent=2))
            sys.exit(0)
        if opts.target is not None:
            current={k:opts.target for k in ("cpu","ram","gpu")}
        for k in ("cpu","ram","gpu"):
            value=getattr(opts,k+"_target")
            if value is not None:current[k]=value
        try:current=targets(**current)
        except ValueError as exc:parser.error(str(exc))
        save(selected/"targets.json",current)
        print(json.dumps({"run":selected.name,"targets":current}))
    elif opts.history:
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
        if opts.target is None:opts.target=90
        if not (24<=opts.games<=20000 and 1<=opts.pairs<=512 and 1<=opts.target<=100 and 1<=opts.epochs<=32 and opts.rounds>=1):
            parser.error("Invalid run settings")
        STORE.mkdir(exist_ok=True,parents=True)
        for _ in range(opts.rounds):
            effective=run(opts)
            opts.cpu_target,opts.ram_target,opts.gpu_target=(effective[k] for k in ("cpu","ram","gpu"))
