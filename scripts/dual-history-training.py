"""Train two independent history-aware OPAI policies with local, verified self-play."""
import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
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

from dual_history_rollouts import gate, Inference, RulesWorker, TimeLimit, arena, buddy_learning_rate, decode, record, run_games, stable_seed, tournament, winning_side
from dual_history_proposal import process_staged_proposal
from dual_history_adoption import process_confirmed_duel
from history_policy import initial_policy, load_policy, save_policy, choose_batch, fit_candidate, policy_info, load_buddy_target_calibration
from neural_publication import publish_bytes

ROOT=Path(__file__).resolve().parents[1]
BASE=Path("D:/OP-Sim-Game/training/opai-starts-20261202-212051/warm/opai-starts-20261202-212051/r138/model.json")
PACK=Path("D:/OP-Sim-Game/training/dual-history")
DISPLAY=ROOT/"runtime/training/dual-history/status.json"
iso=lambda timestamp: datetime.fromtimestamp(timestamp,timezone.utc).isoformat(timespec="seconds")
learner_memory=threading.Lock()


def write(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    if not publish_bytes(path,json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()):
        raise OSError(f"Could not publish {path.name}")


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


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
                    report=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu=utilization.gpu,memory.used,memory.total,clocks.sm,temperature.gpu,power.draw,power.limit","--format=csv,noheader,nounits"],
                        text=True,timeout=4,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
                    values=[float(x) for x in report.strip().split(",")]
                    h.update(zip(("gpuPercent","vramUsedMiB","vramTotalMiB","gpuClockMHz","gpuTempC","gpuWatts","gpuPowerLimitWatts"),values))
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
        self.learner=None
        self.target_calibration=None
        self.buddy_screens=[]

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
        pods=self.state.get("podCount",self.args.pods)
        if free<2.0:
            workers=max(1,workers-1);flight=max(2,flight//2)
            pods=max(1,pods//2)
            why="Reduced resident games to preserve memory for the table."
        elif cpu>93:
            workers=max(1,workers-1)
            why="Reduced rules workers after sustained CPU pressure."
        elif cpu<80 and free>3.0 and gpu<82 and workers<self.args.max_workers:
            workers+=1
            why="Added a rules worker to feed more independent decisions to the GPU."
        elif free>3.3 and gpu<82 and pods<self.args.max_pods:
            pods+=1
            why="Added a complete tournament per update for broader experience and fuller GPU batches."
        elif gpu<82 and cpu<87 and flight<12 and free>3:
            flight=min(12,flight+2)
            why="Increased live games per worker to broaden inference batches."
        else:why="Retained measured concurrency and memory headroom."
        self.display.update(self.name,workers=workers,inFlight=flight,podCount=pods,optimization=why)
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

    def finish_commit(self):
        journal=self.folder/"pending-commit.json"
        if not journal.is_file():return
        tx=read(journal)
        meta=tx["epoch"]
        target=self.folder/f"epoch-{meta['epoch']:04}"/f"attempt-{meta['attempt']}"
        if meta["format"]!=self.name or digest(target/"candidate.pt")!=meta["candidateSha256"]:
            raise ValueError("Pending epoch checkpoint failed verification")
        own=self.folder/"champion.json"
        if read(own)["sha256"] not in {meta["champion"]["sha256"],meta["candidateSha256"]}:
            raise ValueError("Champion changed outside the pending epoch")
        write(target/"epoch.json",meta)
        if tx["promoted"]:
            write(own,tx["promoted"])
            write(self.args.storage/"champions"/(self.name+".json"),tx["promoted"])
        learner=self.folder/"learner.json"
        if tx["learner"]:write(learner,tx["learner"])
        else:learner.unlink(missing_ok=True)
        journal.unlink()

    def init(self):
        self.display.update(self.name,phase="Loading",error=None)
        self.finish_commit()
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
        founder=self.folder/"founder.pt"
        pointer=read(own) if own.exists() else read(shared) if shared.exists() and not self.args.fresh else None
        if pointer:
            path=Path(pointer["path"])
            if digest(path)!=pointer["sha256"]:raise ValueError("Champion hash disagrees with registry")
            self.champ=load_policy(path,self.name)
            if not founder.exists():
                if own.exists():raise ValueError("Run founder is missing from an existing training campaign")
                if not publish_bytes(founder,path.read_bytes()) or digest(founder)!=pointer["sha256"]:
                    raise IOError("Failed to preserve the original starting checkpoint")
        else:
            self.champ=initial_policy(self.name,self.args.baseline,seed=stable_seed(self.name,"start")%2**31)
            path=self.folder/"founder.pt"
            save_policy(self.champ,path)
            pointer={"path":str(path),"sha256":digest(path),"version":"founder-"+digest(path)[:10]}
        write(own,pointer)
        if not shared.exists():write(shared,pointer)
        self.pointer=pointer
        calibration=self.folder/"challenger-calibration.json"
        if self.name=="buddy" and calibration.is_file():
            self.target_calibration=load_buddy_target_calibration(calibration,founder_sha256=digest(founder),
                pool_hash=manifest["poolHash"],rules_version=manifest["rulesVersion"],encoder=manifest["encoder"])
        self.learner_file=self.folder/"learner.json"
        if self.learner_file.exists():
            latest=read(self.learner_file)
            if latest.get("parentSha")==pointer["sha256"] and Path(latest["path"]).is_file() and digest(Path(latest["path"]))==latest["sha256"]:
                self.learner=load_policy(latest["path"],self.name)
        completed=[];games=arena_games=decisions=0
        for f in sorted(self.folder.glob("epoch-*/attempt-*/epoch.json")):
            h=read(f)
            if h["status"]=="complete":
                completed.append(h)
                games+=h["completeGames"];decisions+=h["decisions"];arena_games+=h["lastGate"]["games"]
            else:
                for g in (f.parent/"selfplay").glob("*.json.gz"):
                    with gzip.open(g,"rb") as stream:decisions+=len(decode(stream.read())["decisions"])
                    games+=1
                arena_games+=sum(1 for sub in ("arena","confirmation") for g in (f.parent/sub).glob("*.json.gz"))
        next_pod=sum(h.get("podCount",1) for h in completed)
        history=[h["summary"] for h in completed]
        if self.name=="buddy":
            self.buddy_screens=[h["screen"] for h in completed if "screen" in h and h["champion"]["sha256"]==pointer["sha256"]]
        if completed and "nextLearningRate" in completed[-1]:
            self.display.update(self.name,learningRate=completed[-1]["nextLearningRate"])
        proposals=[read(f) for f in self.folder.glob("proposals/*/result.json")]
        adoptions=[read(f) for f in self.folder.glob("adoptions/*/result.json")]
        arena_games+=sum(1 for part in ("screen","confirmation") for _ in self.folder.glob(f"proposals/*/{part}/*.json.gz"))
        self.display.update(self.name,games=games,decisions=decisions,arenaGames=arena_games,completedEpochs=max((e["epoch"] for e in completed),default=0),
            history=history,promotions=sum(h["promoted"] for h in history+proposals+adoptions),firstPod=next_pod,podCount=self.state.get("podCount",self.args.pods))
        self.display.update(self.name,champion=pointer["version"],deckCount=self.size,cardCount=manifest["cards"],
            leaderCount=manifest["leaders"],poolHash=manifest["poolHash"],parameters=policy_info(self.champ),
            rulesVersion=manifest["rulesVersion"],featureEncoder=manifest["encoder"])

    def epoch(self,number,attempt):
        start=time.monotonic()
        s=self.state
        key=f"{self.run['runId']}/{self.name}"
        folder=self.folder/f"epoch-{number:04}"/f"attempt-{attempt}"
        folder.mkdir(parents=True,exist_ok=True)
        parent=self.pointer
        previous=read(folder/"epoch.json") if (folder/"epoch.json").is_file() else None
        pod=previous.get("firstPod",number-1) if previous else s["firstPod"]
        pod_count=previous.get("podCount",1) if previous else s["podCount"]
        specs=[g for n in range(pod,pod+pod_count) for g in tournament(self.name,self.size,key,number,n)]
        if attempt>1:
            for g in specs:g["seed"]+=f"/retry-{attempt}"
        self.display.update(self.name,phase="Self-play",epoch=number)
        meta=previous or {"epoch":number,"attempt":attempt,"format":self.name,"champion":parent,"rulesVersion":s["rulesVersion"],
              "poolHash":s["poolHash"],"encoder":s["parameters"]["schema"],"startedAt":iso(time.time()),"status":"collecting"}
        if meta["champion"]["sha256"]!=parent["sha256"] or meta["poolHash"]!=s["poolHash"]:
            raise ValueError("Resume requires the original champion and deck pool")
        meta.update(firstPod=pod,podCount=pod_count)
        meta["featureEncoder"]=s["featureEncoder"]
        meta["workerRevision"]=self.run["sessions"][-1]["commit"]
        write(folder/"epoch.json",meta)
        rows=self.play(specs,folder/"selfplay")
        with self.lock:
            if s.get("error"):
                s["lastRecovery"]=s.pop("error")
        collection=meta.get("collectionSeconds") or (time.monotonic()-start)
        decisions=sum(r["decisions"] for r in rows)
        self.display.update(self.name,phase="CUDA training",decisionsPerSecond=round(decisions/max(.01,collection),1))
        meta.update(completeGames=len(rows),decisions=decisions,collectionSeconds=collection)
        write(folder/"epoch.json",meta)
        model=folder/"candidate.pt"
        if model.is_file() and meta.get("candidateSha256")==digest(model) and "fit" in meta:
            candidate,metrics=load_policy(model,self.name),meta["fit"]
        else:
            meta["status"]="fitting"
            write(folder/"epoch.json",meta)
            # Only one large batch holds decoded training tensors at a time. Frozen-policy
            # inference for the other format may continue on CUDA during CPU data preparation.
            with learner_memory:
                samples=[]
                for row in rows:
                    with gzip.open(row["path"],"rb") as f:samples.append(decode(f.read()))
                staged=self.target_calibration if self.champ.buddy_target_prior is None else None
                starting_learner=self.learner
                if staged and starting_learner is not None and starting_learner.buddy_target_prior!=staged:starting_learner=None
                candidate,metrics=fit_candidate(self.champ,samples,seed=stable_seed(key,number,attempt)%2**31,
                    lr=self.state.get("learningRate",.00022),minibatch=128,passes=2,starting_candidate=starting_learner,buddy_target_prior=staged,
                    deadline=time.monotonic()+max(0,self.run["endsUnix"]-time.time()))
                del samples
                if staged:metrics["challengerCalibration"]={"schema":staged["schema"],"bias":staged["bias"],"founderSHA256":staged["founderSHA256"]}
            if not metrics["updates"] or metrics["interrupted"]:raise TimeLimit()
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
        kl=abs(metrics["validationApproxKL"])
        learner={"path":str(model),"sha256":meta["candidateSha256"],"parentSha":parent["sha256"]}
        new_pointer=None
        if promoted:
            new_pointer={"path":str(model),"sha256":meta["candidateSha256"],"version":f"{self.name}-e{number:04}-"+meta["candidateSha256"][:10]}
        reset=kl>.035 or (score["score"]<=.30 and score["pairLosses"]>=score["pairWins"]+5)
        keep_learner=not promoted and not reset
        rate=round(decisions/max(.01,collection),1)
        lr=self.state.get("learningRate",.00022)
        if self.name=="buddy":
            self.buddy_screens.append(screen)
            next_lr=buddy_learning_rate(self.buddy_screens,lr,kl)
            if promoted:self.buddy_screens=[]
        else:
            next_lr=max(.00005,lr*.72) if kl>.035 else min(.00032,lr*1.08) if kl<.001 else lr
        line={"epoch":number,"games":s["games"],"decisions":s["decisions"],"rate":rate,"winRate":score["score"],
              "podCount":pod_count,"learnerSteps":int(candidate.training_steps),
              "validationHistoryTV":metrics.get("validationHistoryTV"),"validationActionStatusTV":metrics.get("validationActionStatusTV"),
              "gateGames":score["games"],"gateWins":score["wins"],"promoted":promoted,"seconds":round(time.monotonic()-start,1)}
        meta.update(status="complete",screen=screen,lastGate=score,learningRate=lr,nextLearningRate=next_lr,finishedAt=iso(time.time()),summary=line)
        write(self.folder/"pending-commit.json",{"epoch":meta,"promoted":new_pointer,"learner":learner if keep_learner else None})
        self.finish_commit()
        if promoted:self.champ,self.pointer=candidate,new_pointer
        self.learner=candidate if keep_learner else None
        with self.lock:
            s.update(champion=self.pointer["version"],promotions=s["promotions"]+int(promoted),lastGate=score,
                     learningRate=next_lr,completedEpochs=number,history=[*s["history"],line],lastFit=metrics,firstPod=pod+pod_count,
                     learnerSteps=int((self.learner or self.champ).training_steps),learnerVersion=learner["sha256"][:12] if self.learner is not None else self.pointer["version"])
        self.tune();self.display.snapshot()
        print(self.name,number,line,flush=True)

    def run_loop(self):
        try:
            self.init()
            while not self.stop.is_set() and time.time()<self.run["endsUnix"]:
                number=self.state["completedEpochs"]+1
                root=self.folder/f"epoch-{number:04}"
                if not any(root.glob("attempt-*/epoch.json")):
                    try:proposal=process_staged_proposal(self) if self.name=="buddy" else process_confirmed_duel(self)
                    except TimeLimit:break
                    if proposal is not None:
                        if proposal["promoted"]:self.buddy_screens=[]
                        promotions=sum(h["promoted"] for h in self.state["history"])
                        promotions+=sum(read(f)["promoted"] for f in self.folder.glob("proposals/*/result.json"))
                        promotions+=sum(read(f)["promoted"] for f in self.folder.glob("adoptions/*/result.json"))
                        self.display.update(self.name,promotions=promotions)
                        self.display.snapshot()
                attempt=max((int(f.name.split("-")[-1]) for f in root.glob("attempt-*")),default=1)
                if (root/f"error-{attempt}.json").exists():attempt+=1
                try:self.epoch(number,attempt)
                except TimeLimit:break
                except Exception as e:
                    if self.stop.is_set() or time.time()>=self.run["endsUnix"]:break
                    if (self.folder/"pending-commit.json").is_file():
                        self.init()
                        continue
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
    p.add_argument("--max-pods",type=int,default=4)
    p.add_argument("--pairs",type=int,default=12)
    p.add_argument("--fresh",action="store_true",help="Start from the catalog baseline even if a history champion exists")
    p.add_argument("--no-dashboard",action="store_true")
    args=p.parse_args()
    if not args.run_id.replace("-","").replace("_","").isalnum() or not (0<args.hours<=168) or not (1<=args.workers<=args.max_workers<=16) or not (1<=args.in_flight<=32) or not (1<=args.pods<=args.max_pods<=32) or args.pairs<2:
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
        revision=subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
        if "sessions" not in run:
            run["sessions"]=[{"commit":run["commit"],"startedAt":run["startedAt"]}]
        run["sessions"].append({"commit":revision,"startedAt":iso(time.time()),"pid":os.getpid(),
            "initialPods":args.pods,"maxPods":args.max_pods})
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
    if os.name=="nt":
        # Keep the workstation awake for the requested timed run; allow the display to sleep.
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
    try:main()
    finally:
        if os.name=="nt":ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
