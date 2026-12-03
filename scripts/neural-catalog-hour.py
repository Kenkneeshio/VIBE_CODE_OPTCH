"""Run timed 1v1 catalog-wide neural self-play and assess frozen checkpoints afterward."""
import argparse
import gzip
import json
import os
import runpy
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

from neural_resources import ResourceController, targets
from neural_prefetch import RolloutBuffer
from neural_plateau import next_plan
from neural_publication import publish_workflow_ledger
from neural_posttraining import finish_run, next_karoo_weights

infra = runpy.run_path(str(Path(__file__).with_name("neural-hybrid.py")))
read, save = infra["read"], infra["save"]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder", type=Path)
    p.add_argument("--seconds", type=int, default=3600)
    p.add_argument("--until", type=float, help="Absolute Unix deadline for training updates")
    p.add_argument("--initial-model", type=Path, help="Continue from compatible catalog policy weights")
    p.add_argument("--shared-value-report",type=Path,help="Reuse a frozen simulator value prior for a controlled experiment")
    p.add_argument("--defer-posttraining",action="store_true",help="Stop after the engine holdout and let the comparison driver run the replay gates")
    p.add_argument("--workers", type=int, default=12)
    p.add_argument("--games", type=int, default=192)
    p.add_argument("--epochs",type=int,default=4)
    p.add_argument("--minibatch",type=int,default=96)
    p.add_argument("--patience",type=int,default=2)
    p.add_argument("--learning-rate",type=float,default=.00006)
    p.add_argument("--scoring",choices=("adaptive","cpu"),default="adaptive")
    p.add_argument("--format",choices=("tournament","random"),default="tournament")
    p.add_argument("--pairs", type=int, default=256)
    p.add_argument("--stale-rounds", type=int, default=4)
    p.add_argument("--resume",action="store_true")
    p.add_argument("--replay-warm-start",action="store_true",help="Use the catalog baseline and replay-trained candidate in this run's lessons folder")
    p.add_argument("--whole-tournaments",action="store_true")
    p.add_argument("--all-cards",action="store_true",help="Mix full catalog coverage decks with competitive decks in four-player tournaments")
    p.add_argument("--full-duration",action="store_true",help="Restart plateaued learning blocks from the best checkpoint until the requested time")
    p.add_argument("--no-publish",action="store_true",help="Keep an isolated benchmark off the shared training dashboard")
    a = p.parse_args()
    if a.whole_tournaments and (a.format!="tournament" or a.games<96 or a.games%24):
        p.error("Whole-tournament training needs complete tournament groups")
    if (a.stale_rounds<1 or a.seconds<1 or a.workers<1 or a.workers>min(a.games,os.cpu_count() or 1) or a.games<12
            or a.epochs<1 or a.minibatch<1 or a.patience<0 or not 0<a.learning_rate<1 or a.pairs<1):
        p.error("Invalid time, worker count, deal count, or PPO settings")
    root = a.folder.resolve()
    if (root/"status.json").exists() and not a.resume:
        p.error("Use a fresh run directory")
    if a.resume and (root/"status.json").exists() and read(root/"status.json")["phase"] in ("post-training","finished"):
        if not a.defer_posttraining:finish_run(root,not a.no_publish)
        return
    root.mkdir(parents=True, exist_ok=True)
    start = root/"start"
    start.mkdir(exist_ok=True)
    pool = root/"decks.json"
    if not pool.exists():
        subprocess.run(["node","scripts/neural-deck-pool.mjs",pool,*(["--all-cards"] if a.all_cards else [])],check=True)
    if a.all_cards and (not a.whole_tournaments or not read(pool).get("competitiveCount")):
        p.error("--all-cards requires a coverage pool and --whole-tournaments")
    base = json.loads(gzip.decompress(Path("data/neural/localopaimodelv0/model.json.gz").read_bytes()))
    base["encoderVersion"] = "catalog-public-v1"
    base["mean"].extend([0]*72)
    base["scale"].extend([1]*72)
    for w in base["layers"][0]["weight"]:
        w.extend([0]*72)
    champion=Path("runtime/training/catalog-champion.json.gz")
    if not a.resume:
        if a.initial_model:
            raw=a.initial_model.read_bytes()
            model=json.loads(raw)
            if model["encoderVersion"]!=base["encoderVersion"] or len(model["mean"])!=len(base["mean"]):
                raise ValueError("Incompatible starting policy")
            (start/"model.json").write_bytes(raw)
        elif a.replay_warm_start:
            (start/"model.json").write_bytes((root/"lessons"/"baseline.json").read_bytes())
        elif (karoo_seed:=next_karoo_weights(read(pool))) is not None:
            (start/"model.json").write_bytes(karoo_seed)
        elif champion.exists():
            selected=gzip.decompress(champion.read_bytes())
            if json.loads(selected)["encoderVersion"]!="catalog-public-v1":raise ValueError("Incompatible catalog champion")
            (start/"model.json").write_bytes(selected)
        else:save(start/"model.json",base)
    env = {**os.environ,"OPAI_DECK_POOL":str(pool),"OPAI_SCHEDULE_SEED":root.name,
           "OPAI_COLLECT_DEVICE":"cpu","OPAI_RESOURCE_CONTROL":str(root/"control.json")}
    save(root/"scoring.json",dict(mode=a.scoring,python=sys.executable,tournament=a.format=="tournament",
                                  **({"entrants":4} if a.whole_tournaments else {})))
    limits = targets(95,95,95,95)
    save(root/"targets.json", limits)
    save(root/"control.json",dict(workers=a.workers,inFlight=1,gpuShare=0,ramHeadroomMiB=2048))
    if a.resume and (root/"hardware.jsonl").exists():
        previous=read(root/"status.json")
        if previous["phase"]=="finished" or "trainingStopped" not in previous:
            raise ValueError("Can resume only a stopped training job")
        (root/"hardware.jsonl").rename(root/("hardware-"+str(time.time_ns())+".jsonl"))
    stop, samples, jobs, errors = threading.Event(), [], [], []
    monitor = threading.Thread(target=infra["monitor"], args=(stop,samples,root,jobs,errors,ResourceController(limits,a.workers),limits),daemon=True)
    monitor.start()
    s = dict(phase="starting",started=time.time(),rounds=[],games=0,decisions=0,moves=0,distinctDecks=0,
             poolSize=len(read(pool)["decks"]),workers=a.workers,paidCalls=0,trainingSeconds=a.seconds)
    if a.resume:
        s=read(root/"status.json")
        if s["phase"]=="finished" or "trainingStopped" not in s:raise ValueError("Can resume only a stopped training job")
        s["downtimeSeconds"]=s.get("downtimeSeconds",0)+time.time()-s.pop("trainingStopped")
        if s.get("phase")=="failed":
            s.setdefault("interruptions",[]).append({"stage":s.pop("failedStage",None),"error":s.pop("error",None),"roundFolder":s.get("folder")})
        s["phase"]="resuming"
        s["workers"]=a.workers
        s["resumedAt"]=time.time()
    s.update(wholeTournamentBatches=a.whole_tournaments,fullDuration=a.full_duration)
    end=s["started"]+a.seconds+s.get("downtimeSeconds",0)
    if a.until:
        end=min(end,a.until)
        s["trainingSeconds"]=int(end-s["started"]-s.get("downtimeSeconds",0))
        s["deadline"]=end
    def record():
        s["updated"]=time.time()
        save(root/"status.json",s)
        if not a.no_publish:
            save(Path("public/training-live.json"),s)
            publish_workflow_ledger(s)
    def run(folder,task,cmd,cutoff=None):
        s.update(phase=task,folder=folder.name);record()
        with (folder/(task+".log")).open("w",encoding="utf8") as log:
            proc=subprocess.Popen(list(map(str,cmd)),stdout=log,stderr=subprocess.STDOUT,env=env)
            jobs.append((task,proc))
            try:
                code=proc.wait(timeout=max(.1,cutoff-time.time()) if cutoff else None)
            except subprocess.TimeoutExpired:
                proc.kill();proc.wait();raise
            if code:raise RuntimeError("See "+str(folder/(task+".log")))
    def evaluate(folder,label,pairs):
        run(folder,label,["node","scripts/neural-evaluate.mjs",folder,pairs,label,"independent",a.workers,"cpu"])
        result=read(folder/("paired-"+label+".json"))
        if result["unfinished"]:raise RuntimeError("Unfinished evaluation games")
        return result["modelWins"]
    current=best=start
    covered=set()
    buffer=RolloutBuffer(root)
    reference=None
    try:
        if not a.no_publish:
            pointer=Path("runtime/training/current-catalog-run.txt")
            pointer.parent.mkdir(parents=True,exist_ok=True)
            pointer.write_text(str(a.folder),encoding="utf8")
        record()
        if not a.no_publish:
            subprocess.Popen([os.getenv("OPAI_MONITOR_PYTHON",sys.executable),"scripts/plot-astra-progress.py","--follow",root])
            for script in ["neural-catalog-live.py","neural-watch-data.py","neural-tournament-feed.py"]:
                subprocess.Popen([sys.executable,"scripts/"+script,root])
        if not a.resume:
            reference=subprocess.Popen([sys.executable,"scripts/neural-background-reference.py",root,str(a.pairs)])
            if a.shared_value_report:
                save(root/"value.json",read(a.shared_value_report))
            else:
                run(root,"corpus",["node","scripts/neural-game-corpus.mjs"])
                run(root,"value",[sys.executable,"scripts/neural-game-value.py","--report",root/"value.json"])
        val=read(root/"value.json")
        prior=[]
        if val.get("status")=="trained":
            prior=["--simulator-prior",Path(os.getenv("GAME_DATA_DIR","runtime"))/"training/live-games/value-history"/val["datasetVersion"]/"model.json"]
        dev=root.name+"-dev"
        if a.resume:
            current=root/s.get("latest","start");best=root/s.get("best","start");score=s["bestDevWins"]
            for row in s["rounds"]:
                for pair in read(root/("r%03d"%row["round"])/"games.jsonl.meta.json")["deckSchedule"]:covered.update(pair)
        else:
            score=evaluate(start,dev,48)
            s["initialDevWins"]=s["bestDevWins"]=score
            if a.replay_warm_start:
                current=root/"lessons"
                before=read(current/"exam-baseline.json");after=read(current/"exam-model.json")
                assert before["modelSha256"]==infra["digest"](start/"model.json") and after["modelSha256"]==infra["digest"](current/"model.json")
                warm_score=evaluate(current,dev,48)
                s["replayLessons"]={"before":before,"after":after,"developmentWins":warm_score}
                if warm_score>=score:
                    best,score=current,warm_score
                s.update(latest=current.name,best=best.name,bestDevWins=score)
                record()
        for i in range(len(s["rounds"])+1,10000):
            offset=s.get("blockOffset",0)
            recent_rounds=[{**r,"round":j+1} for j,r in enumerate(s["rounds"][offset:])]
            plan=next_plan(recent_rounds,s.get("blockInitialWins",s["initialDevWins"]),a.stale_rounds)
            s["trainingPlan"]=plan
            if plan["stop"]:
                if not a.full_duration:
                    s["stopReason"]="No sustained improvement after two recovery trials"
                    break
                current=best
                s.setdefault("completedBlocks",[]).append({"throughRound":i-1,"retained":best.name,"devWins":score})
                s.update(blockOffset=i-1,blockInitialWins=score)
                plan=next_plan([],score,a.stale_rounds)
                s["trainingPlan"]=plan
            if plan["restart"]:
                current=best
            block=len(s.get("completedBlocks",[]))
            temperature=plan["temperature"]*([1.,.9,1.12][block%3])
            remaining=end-time.time()
            estimate=statistics.median(r["seconds"] for r in s["rounds"][-3:]) if s["rounds"] else 85
            if remaining<16:break
            count=min(a.games,max(12,int(a.games*max(0,remaining-10)/max(1,estimate))))
            if a.format=="tournament":
                count-=count%24
                if count<96:break
            folder=root/f"r{i:03d}"
            begin=time.time()
            env["OPAI_GAME_OFFSET"]=str(s["games"])
            data=folder/"games.jsonl"
            s.update(phase="collect",folder=folder.name);record()
            reused=buffer.consume(current/"model.json",folder,i,count,s["games"],end,temperature)
            manifest=Path(str(data)+".meta.json")
            if a.resume and not reused and data.is_file() and manifest.is_file():
                existing=read(manifest)
                expected=dict(seed=root.name+"/"+str(i),games=count,scheduleOffset=s["games"],temperature=temperature,
                              modelSha=infra["digest"](current/"model.json"),deckPoolSha=infra["digest"](pool),
                              trainingOpponent="same-neural-checkpoint",learningSeats="both")
                reused=all(existing.get(key)==value for key,value in expected.items())
            if not reused:
                if folder.exists() and a.resume:
                    archived=root/"interrupted"
                    archived.mkdir(exist_ok=True)
                    folder.rename(archived/(folder.name+"-"+str(time.time_ns())))
                folder.mkdir()
                run(folder,"collect",["node","scripts/neural-rl-collect.mjs",current/"model.json",data,root.name+"/"+str(i),count,a.workers,temperature,"--self-play"],end)
            m=read(Path(str(data)+".meta.json"))
            run(folder,"audit",["node","scripts/neural-verify-rollout.mjs",data,current/"model.json",2],end)
            recent=s["rounds"][-3:]
            if (len(recent)==3 and all(r["epoch"]==0 for r in recent) and remaining>2*estimate and count==a.games
                        and not read(root/"control.json").get("memoryPressure")):
                buffer.start(current/"model.json",i+1,count,s["games"]+count,a.workers,env,jobs,temperature)
            run(folder,"fit",[sys.executable,"scripts/neural-ppo.py",current/"model.json",data,folder,"--device","cuda",
                              "--epochs",a.epochs,"--batch-size",a.minibatch*plan["batchFactor"],"--step-size","fixed",
                              "--lr",a.learning_rate*plan["lrFactor"]*([1.,1.5,.75][block%3]),"--patience",a.patience,
                              *(["--whole-tournaments"] if a.whole_tournaments else []),*prior],end)
            fit=read(folder/"ppo-metrics.json")
            for pair in m["deckSchedule"]:covered.update(pair)
            s["games"]+=count;s["decisions"]+=m["decisions"];s["moves"]+=m["moves"];s["distinctDecks"]=len(covered)
            row=dict(round=i,games=count,decisions=m["decisions"],seconds=time.time()-begin,epoch=fit["bestEpoch"],sha=infra["digest"](folder/"model.json"))
            s["rounds"].append(row)
            row["prefetched"]=reused
            row.update(planLevel=plan["level"],trainingPlan=plan["name"],behaviorCheckpoint=fit["sourceSha256"])
            if a.whole_tournaments:
                batch=fit["optimizerBatch"]
                assert all(epoch["training"]["optimizerSteps"]==batch["trainingTournaments"] for epoch in fit["epochs"])
                row["optimizerBatch"]=batch
            s["pipeline"]={"used":buffer.used,"discardedAfterChange":buffer.missed}
            current=folder
            s["latest"]=folder.name;record()
            if i%4==0 and remaining>30:
                wins=evaluate(folder,dev,48)
                row["devWins"]=wins
                if wins>score:best,score=folder,wins
                s.update(best=best.name,bestDevWins=score)
            row["seconds"]=time.time()-begin;record()
    except subprocess.TimeoutExpired:
        s["cutoffPhase"]=s["phase"]
    except Exception as exc:
        s["failedStage"]=s["phase"];s["phase"]="failed";s["error"]=str(exc);raise
    finally:
        buffer.cancel()
        s["trainingStopped"]=time.time();record()
        stop.set();monitor.join()
        s.update(hardware=infra["summary"](samples),monitorErrors=errors);record()
    current_wins=None
    if current!=start and best!=current:
        current_wins=evaluate(current,dev,48)
        if current_wins>score:best,score=current,current_wins
    candidate=best if best!=start else current
    if a.replay_warm_start and best==start:
        # Choose the strongest distinct challenger on development before opening the holdout.
        scored=[(root/"lessons",s["replayLessons"]["developmentWins"])]
        scored.extend((root/f"r{r['round']:03d}",r["devWins"]) for r in s["rounds"] if "devWins" in r)
        if current_wins is not None:scored.append((current,current_wins))
        baseline_sha=infra["digest"](start/"model.json")
        distinct=[(f,w) for f,w in scored if infra["digest"](f/"model.json")!=baseline_sha]
        candidate=max(distinct,key=lambda row:row[1])[0] if distinct else start
    label=root.name+"-holdout"
    if reference is not None:reference.wait()
    s["referenceWins"]=evaluate(start,label,a.pairs)
    s["candidateWins"]=evaluate(candidate,label,a.pairs) if candidate!=start else s["referenceWins"]
    s.update(phase="post-training",candidate=candidate.name,bestDevelopment=best.name,bestDevWins=score,holdoutGames=2*a.pairs,ended=time.time());record()
    if not a.defer_posttraining:finish_run(root,not a.no_publish)


if __name__=="__main__":
    main()
