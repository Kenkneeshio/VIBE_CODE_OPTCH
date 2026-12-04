"""Independent child for dual-throughput-benchmark.py; imports the selected snapshot."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time

import psutil
import torch


def json_bytes(data):
    return json.dumps(data,sort_keys=True,separators=(",",":"),ensure_ascii=False,allow_nan=False).encode()


def load(file):
    return json.loads(file.read_bytes())


def put(file,data):
    file.parent.mkdir(parents=True,exist_ok=True)
    tmp=file.with_suffix(".tmp");tmp.write_bytes(json_bytes(data));tmp.replace(file)


class Meter:
    def __init__(self):
        self.stop=threading.Event();self.samples=[]
        self.thread=threading.Thread(target=self.watch,daemon=True)

    def watch(self):
        proc=psutil.Process()
        # Prime system utilization before the first measurement.
        psutil.cpu_percent()
        seen={};last=time.perf_counter()
        while not self.stop.wait(.7):
            now=time.perf_counter();cpu=0.
            for p in [proc,*proc.children(recursive=True)]:
                try:
                    t=p.cpu_times();key=(p.pid,p.create_time());seconds=t.user+t.system
                    cpu+=max(0.,seconds-seen.get(key,seconds))
                    seen[key]=seconds
                except (psutil.NoSuchProcess,psutil.AccessDenied):continue
            memory=psutil.virtual_memory()
            sample={"time":now,"cpuPercent":psutil.cpu_percent(),"ramPercent":memory.percent,"ramAvailableGiB":memory.available/2**30,
                "processTreeCpuCores":cpu/max(.001,now-last)}
            last=now
            try:
                raw=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu=utilization.gpu,memory.used,power.draw",
                    "--format=csv,noheader,nounits"],text=True,timeout=3,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
                vals=list(map(float,raw.strip().split(",")));sample.update(zip(("gpuPercent","vramMiB","gpuWatts"),vals))
            except (ValueError,OSError,subprocess.SubprocessError):pass
            self.samples.append(sample)

    def summary(self):
        rows=self.samples
        result={"samples":len(rows)}
        for name in ("cpuPercent","ramPercent","ramAvailableGiB","processTreeCpuCores","gpuPercent","vramMiB","gpuWatts"):
            values=[row[name] for row in rows if name in row]
            if values:result[name]={"mean":statistics.mean(values),"peak":max(values),"min":min(values)}
        return result


def audit(folder,fmt,hp,capture):
    """Hash canonical model features and complete legal commands after timing."""
    traces=hashlib.sha256();training=hashlib.sha256();schedule=hashlib.sha256()
    result={};tape={};probes=[]
    for stage in ("selfplay","arena","confirmation"):
        paths=sorted((folder/stage).glob("*.json.gz"))
        if not paths:continue
        decisions=moves=0
        for path in paths:
            with gzip.open(path,"rb") as f:g=json.load(f)
            if len(g["trace"])!=g["moves"] or not g["winner"]:raise ValueError("Incomplete terminal game")
            meta={k:g[k] for k in ("id","seed","first","deckIndices","format","rulesVersion","encoder","poolHash","deckOrderHash")}
            schedule.update(json_bytes([stage,meta,g.get("candidateSide"),g.get("group")]))
            traces.update(json_bytes([stage,g["id"],g["winner"],g["firstPlayer"],g["turn"],g["trace"]]))
            own={}
            for e in g["trace"]:
                menu=e.get("policyMenu",e)
                if menu["legal"]>1:own[e["revision"]]={"index":menu["choice"],"actions":menu["legal"],"seat":e["seat"]}
            moves+=len(g["trace"]);decisions+=len(own)
            if stage=="selfplay":
                if len(own)!=len(g["decisions"]):raise ValueError("Archived decisions do not match legal trace")
                for v in g["decisions"]:
                    p=own[v["revision"]]
                    if p["index"]!=v["index"] or p["actions"]!=v["actions"]:raise ValueError("Taped policy index differs from accepted command")
                    p.update(logp=v["logp"],value=v["value"])
                    training.update(json_bytes([g["id"],g["group"],g["winner"],v["revision"],v["seat"],
                        v["actions"],v["index"],v["logp"],v["value"],v["temperature"]]))
                    for arr in hp._decode(v):training.update(arr.astype("<f4",copy=False).tobytes())
                if capture and len(probes)<96:
                    # Spread probe menus across early/late game and different decks.
                    rows=g["decisions"]
                    for ix in sorted({0,len(rows)//3,2*len(rows)//3,len(rows)-1}):
                        probes.append(rows[ix])
            tape[(stage,g["id"])]=own
        result[stage]={"games":len(paths),"decisions":decisions,"legalActionsExecuted":moves}
    return {"stages":result,"traceHash":traces.hexdigest(),"trainingHash":training.hexdigest(),"scheduleHash":schedule.hexdigest()},tape,probes


def main(out,tag,source,mode,sizing_workers=None):
    implementation=out/source;sys.path.insert(0,str(implementation/"scripts"))
    os.chdir(implementation)
    spec=importlib.util.spec_from_file_location("benchmark_selected_trainer",implementation/"scripts/dual-history-training.py")
    train=importlib.util.module_from_spec(spec);spec.loader.exec_module(train)
    import history_policy as hp
    cfg=load(out/"config.json");target=out/tag;inputs=out/"frozen"
    scratch=None
    if sizing_workers is not None:
        if not 1<=int(sizing_workers)<=16 or mode!="taped" or source!="candidate" or target.parent!=(out/"sizing"):
            raise ValueError("Invalid sizing trial")
        cfg["workers"]=int(sizing_workers)
        scratch=tempfile.TemporaryDirectory(prefix="epoch-",dir=target)
    torch.set_num_threads(1);torch.set_num_interop_threads(1);torch.manual_seed(9177)
    if not torch.cuda.is_available():raise RuntimeError("Benchmark requires CUDA")
    opts=argparse.Namespace(storage=target/"registry",workers=cfg["workers"],max_workers=cfg["workers"],
        in_flight=cfg["inFlight"],pods=cfg["pods"],max_pods=cfg["pods"],pairs=cfg["pairs"],fresh=False)
    work=Path(scratch.name) if scratch else target/"run"
    work.mkdir(exist_ok=scratch is not None)
    os.makedirs(work/"pools")
    names=("duel","buddy")
    for fmt in names:
        info=cfg["models"][fmt];model=inputs/(fmt+".pt");pool=inputs/(fmt+"-pool.json.gz")
        if train.digest(model)!=info["sha256"] or train.digest(pool)!=info["poolSHA256"]:raise ValueError("Frozen input changed")
        put(opts.storage/"champions"/(fmt+".json"),{"path":str(model),"sha256":info["sha256"],"version":info["version"]})
        shutil.copyfile(pool,work/"pools"/pool.name)
    times={n:defaultdict(float) for n in names}
    active_stage={}
    observed_wire={n:set() for n in names}
    greedy_parity={n:{"choices":0,"different":0} for n in names}
    base_choose=train.choose_batch
    tapes=load(out/"tape.json") if mode=="taped" else None
    def choose(model,views,**kw):
        if views:
            v=views[0]
            codec=v.get("codec") or ("binary float32 frame" if isinstance(v.get("base"),(memoryview,bytes,bytearray))
                else "base64 JSON fields" if isinstance(v.get("base"),str) else "numeric JSON fields")
            observed_wire[model.format].add(codec)
        result=base_choose(model,views,**kw)
        if tapes is None:return result
        section=tapes[model.format][active_stage[model.format]]
        for v,r in zip(views,result,strict=True):
            saved=section[v["id"]][str(v["revision"])]
            if (saved["seat"],saved["actions"])!=(v["seat"],v["actions"]):raise ValueError("Divergent taped decision menu")
            if kw["greedy"]:
                comparison=greedy_parity[model.format]
                comparison["choices"]+=1;comparison["different"]+=int(r["index"]!=saved["index"])
            r["index"]=saved["index"]
            if not kw["greedy"]:r.update(logp=saved["logp"],value=saved["value"])
        return result
    broker=train.Inference(choose,train.stable_seed(cfg["seed"],"sampling"))
    stop=threading.Event();context=threading.local()
    run={"runId":cfg["seed"],"endsUnix":time.time()+3600,"sessions":[{"commit":cfg["baseline"]}]}
    states={n:dict(phase="Loading",epoch=0,completedEpochs=0,games=0,decisions=0,arenaGames=0,champion="Loading",
        promotions=0,workers=cfg["workers"],inFlight=cfg["inFlight"],history=[]) for n in names}
    dash=train.Dashboard(work/"status.json",run,states,None)
    def time_call(name,fn,sync=False):
        def wrapped(*args,**kwargs):
            who=getattr(context,"lane",None)
            if not who:return fn(*args,**kwargs)
            if sync:torch.cuda.current_stream().synchronize()
            start=time.perf_counter()
            try:return fn(*args,**kwargs)
            finally:
                if sync:torch.cuda.current_stream().synchronize()
                times[who][name]+=time.perf_counter()-start
        return wrapped
    train.fit_candidate=time_call("optimizerAndValidation",train.fit_candidate,True)
    train.save_policy=time_call("saveCandidate",train.save_policy)
    train.decode=time_call("decodeArchiveJSON",train.decode)
    class ReplayGzip:
        @staticmethod
        @contextmanager
        def open(*args,**kwargs):
            # Attribute replacement is confined to the snapshotted trainer. The
            # replay stream context includes decompression and JSON decoding.
            name=getattr(context,"lane",None);start=time.perf_counter()
            try:
                with gzip.open(*args,**kwargs) as f:yield f
            finally:
                if name:times[name]["readAndDecodeArchive"]+=time.perf_counter()-start
    train.gzip=ReplayGzip
    class MeasuredLane(train.Lane):
        def tune(self):
            # Fixed worker counts are part of the comparison contract.
            pass
        def play(self,specs,path,candidate=None):
            active_stage[self.name]=path.name
            return time_call(path.name,super().play)(specs,path,candidate)
        def execute(self):
            context.lane=self.name
            return time_call("total",self.epoch)(1,1)
    lanes={n:MeasuredLane(n,work/n,run,dash,broker,stop,opts) for n in names}
    meter=Meter()
    begin=time.perf_counter()
    try:
        with ThreadPoolExecutor(2) as ex:
            for job in [ex.submit(l.init) for l in lanes.values()]:job.result()
            torch.cuda.synchronize()
            start=time.perf_counter();meter.thread.start()
            for job in [ex.submit(l.execute) for l in lanes.values()]:job.result()
            torch.cuda.synchronize();end=time.perf_counter()
    finally:
        meter.stop.set()
        if meter.thread.is_alive():meter.thread.join(timeout=5)
        broker.close()
        for l in lanes.values():l.resize(0)
    reference=(tag=="baseline-native")
    details={};captured={};games=decisions=actions=0
    for fmt in names:
        folder=work/fmt/"epoch-0001/attempt-1"
        meta,tape,probes=audit(folder,fmt,hp,reference)
        epoch=load(folder/"epoch.json")
        if epoch["status"]!="complete" or epoch["fit"]["interrupted"] or epoch["fit"]["updates"]<=0:
            raise ValueError("Failed to finish a full optimizer update")
        if epoch["champion"]["sha256"]!=cfg["models"][fmt]["sha256"]:raise ValueError("Wrong training foundation")
        for stage,row in meta["stages"].items():
            games+=row["games"];decisions+=row["decisions"];actions+=row["legalActionsExecuted"]
        if reference:
            captured[fmt]={}
            for (stage,gid),steps in tape.items():captured[fmt].setdefault(stage,{})[gid]=steps
            with gzip.open(out/(fmt+"-probes.json.gz"),"wb",compresslevel=1) as f:f.write(json_bytes(probes))
        else:
            with gzip.open(out/(fmt+"-probes.json.gz"),"rb") as f:probes=json.load(f)
        parent=hp.load_policy(inputs/(fmt+".pt"),fmt)
        choices=base_choose(parent,probes,greedy=True,temperature=.82)
        detail=[{"case":v["id"]+"/"+str(v["revision"]),**p} for v,p in zip(probes,choices,strict=True)]
        checkpoint=folder/"candidate.pt"
        if scratch:
            exported=target/(fmt+".pt");shutil.copyfile(checkpoint,exported);checkpoint=exported
        if tag=="candidate-native":
            filename=cfg["modelVersion"]+"-"+("1v1" if fmt=="duel" else "Buddy")+".pt"
            exported=target/filename
            shutil.copyfile(checkpoint,exported)
            if train.digest(exported)!=train.digest(checkpoint):raise ValueError("Named model export changed")
            checkpoint=exported
        meta.update(stageSeconds=times[fmt],optimizer=epoch["fit"],probe=detail,wire=sorted(observed_wire[fmt]),
            timedGreedyParity=greedy_parity[fmt] if mode=="taped" else None,
            checkpoint={"path":str(checkpoint),"sha256":train.digest(checkpoint),"parentSha256":epoch["champion"]["sha256"]})
        details[fmt]=meta
    if reference:put(out/"tape.json",captured)
    total=end-start
    put(target/"result.json",{"tag":tag,"source":source,"mode":mode,"games":games,"decisions":decisions,
        "legalActionsExecuted":actions,"epochWallSeconds":total,"startupSeconds":start-begin,"startupPlusEpochSeconds":end-begin,
        "gamesPerSecond":games/total,"decisionsPerSecond":decisions/total,"resources":meter.summary(),"lanes":details,
        "gpu":torch.cuda.get_device_name(0),"torch":torch.__version__,"node":subprocess.check_output(["node","--version"],text=True).strip()})
    put(target/"resources.json",meter.samples)
    if scratch:scratch.cleanup()


if __name__=="__main__":
    main(Path(sys.argv[1]),*sys.argv[2:])
