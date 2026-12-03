"""Train two independent history-aware OPAI policies with local, verified self-play."""
import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time
import traceback

import psutil
import torch
from filelock import FileLock

from dual_history_rollouts import Inference, RulesWorker, TimeLimit, arena, decode, record, run_games, stable_seed, tournament, winning_side
from history_policy import initial_policy, load_policy, save_policy, choose_batch, fit_candidate, policy_info
from neural_publication import publish_bytes

ROOT=Path(__file__).resolve().parents[1]
BASE=Path("D:/OP-Sim-Game/training/opai-starts-20261202-212051/warm/opai-starts-20261202-212051/r138/model.json")
PACK=Path("D:/OP-Sim-Game/training/dual-history")
DISPLAY=ROOT/"runtime/training/dual-history/status.json"
iso=lambda timestamp: datetime.fromtimestamp(timestamp,timezone.utc).isoformat(timespec="seconds")


def write(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    if not publish_bytes(path,json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()):
        raise OSError(f"Could not publish {path.name}")


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def gate(games):
    pairs={}
    wins=losses=draws=0
    for game in games:
        actual=winning_side(game["winner"])
        score=0 if actual.lower()=="draw" else (1 if actual==game["candidateSide"] else -1)
        wins+=score==1;losses+=score==-1;draws+=score==0
        pairs.setdefault(game["seed"],[]).append(score)
    if any(len(p)!=2 for p in pairs.values()):raise ValueError("Both sides of every arena deal must complete")
    positive=sum(sum(p)>0 for p in pairs.values());negative=sum(sum(p)<0 for p in pairs.values())
    n=positive+negative
    p=sum(math.comb(n,k) for k in range(positive,n+1))/2**n
    total=len(games)
    return dict(wins=wins,losses=losses,draws=draws,games=total,pairWins=positive,pairLosses=negative,
                pairedOneSidedP=p,score=(wins+.5*draws)/total)


class Dashboard:
    def __init__(self,path,run,lanes,display):
        self.lock=threading.RLock()
        self.path,self.display=path,display
        self.data={**run,"lanes":lanes,"hardware":{},"updatedAt":iso(time.time())}
        self.samples=deque(maxlen=36)

    def update(self,name,**fields):
        with self.lock:self.data["lanes"][name].update(fields)

    def snapshot(self):
        with self.lock:
            self.data["updatedAt"]=iso(time.time())
            write(self.path,self.data)
            if self.display:write(self.display,self.data)

    def sample(self,stop):
        try:
            self._sample(stop)
        except Exception as exc:
            with self.lock:self.data["telemetryError"]=str(exc)

    def _sample(self,stop):
        psutil.cpu_percent()
        with (self.path.parent/"resources.jsonl").open("a",buffering=1) as stream:
            while not stop.is_set():
                ram=psutil.virtual_memory()
                h=dict(cpuPercent=psutil.cpu_percent(),ramPercent=ram.percent,ramAvailableGiB=round(ram.available/2**30,2))
                try:
                    report=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu=utilization.gpu,memory.used,memory.total,clocks.sm,temperature.gpu,power.draw","--format=csv,noheader,nounits"],
                        text=True,timeout=4,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
                    values=[float(x) for x in report.strip().split(",")]
                    h.update(zip(("gpuPercent","vramUsedMiB","vramTotalMiB","gpuClockMHz","gpuTempC","gpuWatts"),values))
                except (OSError,ValueError,subprocess.SubprocessError):pass
                with self.lock:
                    h["freeDiskGiB"]=round(shutil.disk_usage(self.path.parent).free/2**30,1)
                    self.data["hardware"]=h
                    self.samples.append(h)
                    stream.write(json.dumps({"at":iso(time.time()),**h})+"\n")
                self.snapshot()
                stop.wait(4)


class Lane:
    def __init__(self,name,folder,run,display,broker,stop,args):
        self.name,self.folder,self.run=name,folder,run
        self.display,self.broker,self.stop,self.args=display,broker,stop,args
        self.state=display.data["lanes"][name]
        self.lock=display.lock
        self.workers=[]
        self.folder.mkdir(parents=True,exist_ok=True)
        self.last_tick=time.monotonic()
        self.tick_decisions=0
        self.champ=None

    def resize(self,count):
        while len(self.workers)<count:
            w=RulesWorker(ROOT,self.folder,self.name,len(self.workers))
            self.workers.append(w)
        while len(self.workers)>count:self.workers.pop().close()

    def tune(self):
        with self.lock:samples=list(self.display.samples)
        cpu=sum(x["cpuPercent"] for x in samples)/max(1,len(samples))
        free=min([x["ramAvailableGiB"] for x in samples[-6:]] or [8])
        gpu=sum(x.get("gpuPercent",0) for x in samples)/max(1,len(samples))
        workers=self.state["workers"];flight=self.state["inFlight"]
        if free<2.0:
            workers=max(1,workers-1);flight=max(2,flight//2)
            why="Reduced resident games to preserve memory for the table."
        elif cpu>93:
            workers=max(1,workers-1)
            why="Reduced rules workers after sustained CPU pressure."
        elif cpu<80 and free>3.0 and gpu<82 and workers<self.args.max_workers:
            workers+=1
            why="Added a rules worker to feed more independent decisions to the GPU."
        elif gpu<82 and cpu<87 and flight<12 and free>3:
            flight=min(12,flight+2)
            why="Increased live games per worker to broaden inference batches."
        else:why="Retained measured concurrency and memory headroom."
        self.display.update(self.name,workers=workers,inFlight=flight,optimization=why)
        self.resize(workers)

    def progress(self,game,eval_only):
        with self.lock:
            s=self.state
            if eval_only:s["arenaGames"]+=1
            else:
                s["games"]+=1;s["decisions"]+=game["decisions"]
                self.tick_decisions+=game["decisions"]
                now=time.monotonic();elapsed=now-self.last_tick
                if elapsed>=2:
                    s["decisionsPerSecond"]=round(self.tick_decisions/elapsed,1)
                    self.tick_decisions=0;self.last_tick=now

    def play(self,specs,path,candidate=None):
        return run_games(self.workers,self.state["inFlight"],specs,self.champ,candidate,self.broker,path,
            self.run["endsUnix"],self.stop,lambda game:self.progress(game,candidate is not None))

    def init(self):
        self.resize(self.state["workers"])
        manifest=self.workers[0].request({"op":"pool","format":self.name})
        if not manifest.get("decks"):raise RuntimeError(f"Empty {self.name} pool: {list(manifest)}")
        self.size=len(manifest["decks"])
        existing=self.folder/"pool.json.gz"
        if existing.exists():
            with gzip.open(existing,"rb") as f:old=json.load(f)
            if old["poolHash"]!=manifest["poolHash"]:raise RuntimeError("Deck manifest changed mid-run")
        else:record(existing,manifest)
        pools=self.folder.parent/"pools"
        pools.mkdir(exist_ok=True)
        record(pools/(self.name+"-pool.json.gz"),manifest)
        own=self.folder/"champion.json"
        shared=self.args.storage/"champions"/(self.name+".json")
        pointer=read(own) if own.exists() else read(shared) if shared.exists() and not self.args.fresh else None
        if pointer:
            path=Path(pointer["path"])
            if digest(path)!=pointer["sha256"]:raise ValueError("Champion hash disagrees with registry")
            self.champ=load_policy(path,self.name)
        else:
            self.champ=initial_policy(self.name,self.args.baseline,seed=stable_seed(self.name,"start")%2**31)
            path=self.folder/"founder.pt"
            save_policy(self.champ,path)
            pointer={"path":str(path),"sha256":digest(path),"version":"founder-"+digest(path)[:10]}
        write(own,pointer)
        self.pointer=pointer
        self.display.update(self.name,champion=pointer["version"],deckCount=self.size,cardCount=manifest["cards"],
            leaderCount=manifest["leaders"],poolHash=manifest["poolHash"],parameters=policy_info(self.champ),
            rulesVersion=manifest["rulesVersion"])

    def epoch(self,number,attempt):
        start=time.monotonic()
        s=self.state
        key=f"{self.run['runId']}/{self.name}"
        folder=self.folder/f"epoch-{number:04}"/f"attempt-{attempt}"
        folder.mkdir(parents=True,exist_ok=False)
        parent=self.pointer
        pod=(number-1)*self.args.pods
        specs=[g for n in range(pod,pod+self.args.pods) for g in tournament(self.name,self.size,key,number,n)]
        if attempt>1:
            for g in specs:g["seed"]+=f"/retry-{attempt}"
        self.display.update(self.name,phase="Self-play",epoch=number)
        meta={"epoch":number,"attempt":attempt,"format":self.name,"champion":parent,"rulesVersion":s["rulesVersion"],
              "poolHash":s["poolHash"],"encoder":s["parameters"]["schema"],"startedAt":iso(time.time()),"status":"collecting"}
        write(folder/"epoch.json",meta)
        rows=self.play(specs,folder/"selfplay")
        collection=time.monotonic()-start
        decisions=sum(r["decisions"] for r in rows)
        self.display.update(self.name,phase="CUDA training",decisionsPerSecond=round(decisions/max(.01,collection),1))
        meta.update(status="fitting",completeGames=len(rows),decisions=decisions,collectionSeconds=collection)
        write(folder/"epoch.json",meta)
        samples=[]
        for row in rows:
            with gzip.open(row["path"],"rb") as f:samples.append(decode(f.read()))
        with self.broker.lock:
            candidate,metrics=fit_candidate(self.champ,samples,seed=stable_seed(key,number,attempt)%2**31,
                lr=self.state.get("learningRate",.00022),minibatch=96,passes=2,
                deadline=time.monotonic()+max(0,self.run["endsUnix"]-time.time()))
        del samples
        if not metrics["updates"] or metrics["interrupted"]:raise TimeLimit()
        model=folder/"candidate.pt"
        save_policy(candidate,model)
        meta.update(status="evaluating",fit=metrics,candidateSha256=digest(model))
        write(folder/"epoch.json",meta)
        self.display.update(self.name,phase="Paired evaluation")
        trial=arena(self.name,self.size,key+f"/try{attempt}",number,self.args.pairs)
        first=self.play(trial,folder/"arena",candidate)
        score=gate(first);screen=score
        promoted=False
        if score["score"]>=.55 and score["pairedOneSidedP"]<=.1:
            self.display.update(self.name,phase="Confirmation on fresh deals")
            confirm=arena(self.name,self.size,key+f"/confirm/{attempt}",number,self.args.pairs)
            second=self.play(confirm,folder/"confirmation",candidate)
            score=gate(first+second)
            promoted=gate(second)["score"]>.5 and score["pairedOneSidedP"]<=.025
        score["promoted"]=promoted
        if promoted:
            self.champ=candidate
            self.pointer={"path":str(model),"sha256":meta["candidateSha256"],"version":f"{self.name}-e{number:04}-"+meta["candidateSha256"][:10]}
            write(self.folder/"champion.json",self.pointer)
            write(self.args.storage/"champions"/(self.name+".json"),self.pointer)
        rate=round(decisions/max(.01,collection),1)
        kl=abs(metrics["validationApproxKL"])
        lr=self.state.get("learningRate",.00022)
        next_lr=max(.00005,lr*.72) if kl>.035 else min(.00032,lr*1.08) if kl<.001 else lr
        line={"epoch":number,"games":s["games"],"decisions":s["decisions"],"rate":rate,"winRate":score["score"],
              "gateGames":score["games"],"gateWins":score["wins"],"promoted":promoted,"seconds":round(time.monotonic()-start,1)}
        meta.update(status="complete",screen=screen,lastGate=score,finishedAt=iso(time.time()),summary=line)
        write(folder/"epoch.json",meta)
        with self.lock:
            s.update(champion=self.pointer["version"],promotions=s["promotions"]+int(promoted),lastGate=score,
                     learningRate=next_lr,completedEpochs=number,history=[*s["history"],line],lastFit=metrics)
        self.tune();self.display.snapshot()
        print(self.name,number,line,flush=True)

    def run_loop(self):
        try:
            self.init()
            while not self.stop.is_set() and time.time()<self.run["endsUnix"]:
                number=self.state["completedEpochs"]+1
                root=self.folder/f"epoch-{number:04}"
                attempt=1+len(list(root.glob("attempt-*"))) if root.exists() else 1
                try:self.epoch(number,attempt)
                except TimeLimit:break
                except Exception as e:
                    if self.stop.is_set() or time.time()>=self.run["endsUnix"]:break
                    incident={"at":iso(time.time()),"epoch":number,"attempt":attempt,"error":str(e),"trace":traceback.format_exc()}
                    write(root/f"error-{attempt}.json",incident)
                    self.display.update(self.name,phase="Recovering",error=str(e)[:280])
                    self.resize(0)
                    if attempt>=3:raise
                    self.display.update(self.name,workers=max(1,self.state["workers"]-1),inFlight=max(2,self.state["inFlight"]//2))
                    self.resize(self.state["workers"])
            self.display.update(self.name,phase="Finished")
        except Exception as e:
            self.display.update(self.name,phase="Error",error=str(e)[:320])
            print(traceback.format_exc(),flush=True)
            raise
        finally:
            self.resize(0)
            self.display.snapshot()


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--run-id",required=True)
    p.add_argument("--hours",type=float,default=4)
    p.add_argument("--storage",type=Path,default=PACK)
    p.add_argument("--baseline",type=Path,default=BASE)
    p.add_argument("--workers",type=int,default=3,help="Initial rules processes per format")
    p.add_argument("--max-workers",type=int,default=5)
    p.add_argument("--in-flight",type=int,default=5)
    p.add_argument("--pods",type=int,default=1,help="Complete 24-game tournaments per learner update")
    p.add_argument("--pairs",type=int,default=12)
    p.add_argument("--fresh",action="store_true",help="Start from the catalog baseline even if a history champion exists")
    p.add_argument("--no-dashboard",action="store_true")
    args=p.parse_args()
    if not args.run_id.replace("-","").replace("_","").isalnum() or not (0<args.hours<=168) or not (1<=args.workers<=args.max_workers<=16) or not (1<=args.in_flight<=32) or not (1<=args.pods<=32) or args.pairs<2:
        p.error("Invalid training parameters")
    os.chdir(ROOT)
    path=args.storage/"runs"/args.run_id
    path.mkdir(parents=True,exist_ok=True)
    with FileLock(str(args.storage/"trainer.lock"),timeout=0):
        torch.set_num_threads(1);torch.set_num_interop_threads(1)
        if not torch.cuda.is_available():raise ValueError("A working CUDA device is required")
        config=path/"run.json"
        if config.exists():run=read(config)
        else:
            start=time.time();end=start+args.hours*3600
            run=dict(runId=args.run_id,status="running",startedAt=iso(start),endsAt=iso(end),endsUnix=end,durationSeconds=round(args.hours*3600),
                storagePath=str(path),device=torch.cuda.get_device_name(0),paidCalls=0,baseline=str(args.baseline),
                baselineSha256=digest(args.baseline),policy="Same frozen format champion controls every self-play seat",
                commit=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(),pods=args.pods,pairs=args.pairs)
            write(config,run)
        old=read(path/"status.json") if (path/"status.json").exists() else {}
        lanes=old.get("lanes") or {n:dict(phase="Loading",epoch=0,completedEpochs=0,games=0,decisions=0,arenaGames=0,
            champion="Initializing",promotions=0,workers=args.workers,inFlight=args.in_flight,decisionsPerSecond=0,history=[],
            optimization="Batch legal decisions across independent games on the RTX 3090.") for n in ("duel","buddy")}
        dash=Dashboard(path/"status.json",run,lanes,None if args.no_dashboard else DISPLAY)
        stop=threading.Event()
        broker=Inference(choose_batch,stable_seed(args.run_id,"sampling"))
        watcher=threading.Thread(target=dash.sample,args=(stop,),daemon=True)
        dash.snapshot();watcher.start()
        failures=[]
        try:
            with ThreadPoolExecutor(2) as pool:
                jobs={n:pool.submit(Lane(n,path/n,run,dash,broker,stop,args).run_loop) for n in lanes}
                for n,job in jobs.items():
                    try:job.result()
                    except Exception as e:failures.append(n+": "+str(e))
        finally:
            stop.set();broker.close();watcher.join(timeout=6)
            with dash.lock:
                dash.data.update(status="failed" if failures else "complete",finishedAt=iso(time.time()))
                if failures:dash.data["error"]="; ".join(failures)
            dash.snapshot()
        if failures:raise RuntimeError(str(failures))


if __name__=="__main__":
    main()
