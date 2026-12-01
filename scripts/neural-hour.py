"""Time-boxed local neural policy iteration for the premade Roger mirror (from repo root)."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2)+"\n", encoding="utf-8")
    tmp.replace(path)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def sign_test(result):
    scores = result["pairScores"]
    a, b = scores["sweeps"], scores["losses"]
    return sum(math.comb(a+b, k) for k in range(a,a+b+1)) / (2**(a+b))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--minutes", type=float, default=60)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--games", type=int, default=128)
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--run-dir", type=Path)
    parser.add_argument("--bootstrap", type=Path)
    parser.add_argument("--league-every", type=int, default=3, help="Run local reinforcement learning every N generations; zero disables it")
    parser.add_argument("--branches", type=int, default=2)
    parser.add_argument("--tag", default=uuid.uuid4().hex)
    args=parser.parse_args()
    if not (0<args.minutes<=60 and 2<=args.games and 1<=args.workers<=args.games and args.epochs>=1 and args.league_every>=0):
        parser.error("Invalid training limits")
    root=args.run_dir or Path(".cache/neural")/args.tag
    root.mkdir(parents=True,exist_ok=False)
    deadline=time.monotonic()+60*args.minutes
    baseline=Path("data/neural/localopaimodelv0")
    policy_file=Path("data/local-action-policy.json")
    digest=lambda:hashlib.sha256(policy_file.read_bytes()).hexdigest()
    report={"tag":args.tag,"started":time.time(),"engineSha256":digest(),"rounds":[],"status":"running"}
    save(root/"status.json",report)

    def run(cmd, log, cutoff):
        if digest()!=report["engineSha256"]:raise RuntimeError("Frozen engine file changed")
        remaining=cutoff-time.monotonic()
        if remaining<=0:raise subprocess.TimeoutExpired(cmd,0)
        with log.open("w",encoding="utf-8") as stream:
            subprocess.run(list(map(str,cmd)),stdout=stream,stderr=subprocess.STDOUT,check=True,timeout=remaining)

    def evaluate(directory, label, pairs, cutoff):
        run(["node","scripts/neural-evaluate.mjs",directory,pairs,label],root/(label+"-"+directory.name+".log"),cutoff)
        return read(directory/("paired-"+label+".json"))

    best=root/"original"
    best.mkdir()
    shutil.copyfile(baseline/"model.json.gz",best/"model.json.gz")
    dev=args.tag+"-dev"
    training_end=deadline-min(180,args.minutes*6)
    try:
        run(["node","--test","test/roger-rules-conformance.test.mjs","test/neural-features.test.mjs"],root/"rules.log",deadline)
        initial=evaluate(best,dev,16,training_end)
        best_score=report["originalDevelopmentWins"]=initial["modelWins"]
        if args.bootstrap is None:
            demo=root/"engine-demos"
            demo.mkdir()
            data=demo/"games.jsonl"
            run(["node","scripts/neural-collect.mjs",args.games,args.workers,args.tag+"/demos",data],demo/"collection.log",training_end)
            run([sys.executable,"scripts/neural-train.py","--input",data,"--output-dir",demo,
                 "--objective","teacher","--epochs",args.epochs,"--device","cuda"],demo/"epochs.log",training_end)
            args.bootstrap=demo/"model.json"
        for i in range(1,10000):
            if time.monotonic()>=training_end:break
            folder=root/("round-%03d"%i)
            folder.mkdir()
            data=folder/"corrections.jsonl"
            latest=report["rounds"][-1]["folder"] if report["rounds"] else None
            # Explore under the latest candidate even when its development result dipped.
            actor=Path(latest) if latest else best
            try:
                league=bool(args.league_every and i%args.league_every==0 and (actor/"model.json").exists())
                if league:
                    data=folder/"league.jsonl"
                    start=actor/"model.json"
                    run(["node","scripts/neural-rl-collect.mjs",start,data,args.tag+"/league/"+str(i),
                         args.games,args.workers,.8,start,args.bootstrap],folder/"collection.log",training_end)
                    run([sys.executable,"scripts/neural-ppo.py",start,data,folder,"--device","cuda"],
                        folder/"epochs.log",training_end)
                else:
                    run(["node","scripts/neural-corrections.mjs",args.games,args.workers,
                         args.tag+"/train/"+str(i),data,actor/"model.json",args.branches],folder/"collection.log",training_end)
                    train=[sys.executable,"-u","scripts/neural-train.py","--input",data,"--objective","teacher",
                           "--output-dir",folder,"--device","cuda","--epochs",args.epochs,"--batch-size",256]
                    init=(best/"model.json") if (best/"model.json").exists() else (actor/"model.json")
                    if not init.exists() and args.bootstrap: init=args.bootstrap
                    if init.exists():train+=["--init-model",init]
                    run(train,folder/"epochs.log",training_end)
                result=evaluate(folder,dev,16,training_end)
            except subprocess.TimeoutExpired:
                report["interruptedStage"]=str(folder)
                break
            score=result["modelWins"]
            row={"round":i,"folder":str(folder),"developmentWins":score,"games":args.games,
                 "method":"league-ppo" if league else "teacher-corrections",
                 "metadata":read(Path(str(data)+".meta.json")),"bestEpoch":read(folder/("ppo-metrics.json" if league else "metrics.json"))["bestEpoch"]}
            report["rounds"].append(row)
            if score>=best_score and not result["unfinished"]:
                best,best_score=folder,score
            report["best"]=str(best)
            save(root/"status.json",report)
            print("Round",i,"development",score,"/32",flush=True)
            if score>16:
                confirm=evaluate(folder,args.tag+"-qualify-"+str(i),32,deadline)
                row["confirmationP"]=sign_test(confirm)
                if not confirm["unfinished"] and row["confirmationP"]<=.05/(i*(i+1)):
                    report.update(status="confirmed",final=confirm,best=str(folder))
                    break
        if report["status"]=="running":
            result=evaluate(best,args.tag+"-final",48,deadline)
            report.update(status="budget_complete",best=str(best),final=result,finalPairedP=sign_test(result))
    except subprocess.TimeoutExpired:
        report["status"]="budget_expired"
    except Exception as exc:
        report.update(status="error",error=str(exc))
        raise
    finally:
        report["ended"]=time.time()
        save(root/"status.json",report)


if __name__=="__main__":
    main()
