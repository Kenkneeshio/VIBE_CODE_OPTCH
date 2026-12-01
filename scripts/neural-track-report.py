"""Audit two ongoing local training tracks and compare their frozen, independent-shuffle holdout results."""
import argparse
import gzip
import hashlib
import importlib.util
import json
import math
import subprocess
import time
from pathlib import Path

def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))

def save(path,obj):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj,indent=2)+"\n")
    tmp.replace(path)

def exact(sweeps,losses):
    return sum(math.comb(sweeps+losses,k) for k in range(sweeps,sweeps+losses+1))/2**(sweeps+losses)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("self_root",type=Path)
    p.add_argument("engine_root",type=Path)
    p.add_argument("output",type=Path)
    p.add_argument("--bootstrap-holdout",type=Path,required=True)
    p.add_argument("--combined",type=Path,help="Folder containing an equal-weight blend benchmarked on the same seeds")
    args=p.parse_args()
    out=args.output
    out.mkdir(exist_ok=True,parents=True)
    spec=importlib.util.spec_from_file_location("compare",Path(__file__).with_name("neural-compare.py"))
    comp=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(comp)
    roots={"self":args.self_root,"engine":args.engine_root}
    while True:
        states={lane:load(root/"status.json") for lane,root in roots.items()}
        for lane,s in states.items():
            root=roots[lane]
            prev=root/"start"
            for row in s["rounds"]:
                current=root/("r%03d"%row["round"])
                target=current/"audit.json"
                if not target.exists() or target.stat().st_size==0:
                    proc=subprocess.run(["node","scripts/neural-verify-rollout.mjs",str(current/"games.jsonl"),
                                         str(prev/"model.json"),"4"],check=True,capture_output=True,text=True)
                    save(target,json.loads(proc.stdout))
                prev=current
        if all(s["phase"]=="finished" for s in states.values()):break
        time.sleep(25)
    old=load(args.bootstrap_holdout)
    report={"deck":"Gol D. Roger OP13-003, premade mirror","layout":"independent seeded shuffles; seat swap",
            "baseline":old,"tracks":{}}
    for lane,s in states.items():
        final=s["final"]
        if final.get("layout")!="independent" or final["unfinished"]:raise ValueError("Invalid final benchmark")
        model_file=roots[lane]/s["best"]/"model.json"
        if hashlib.sha256(model_file.read_bytes()).hexdigest()!=final["modelSha256"]:raise ValueError("Selected checkpoint changed")
        pair=final["pairScores"]
        comparison=comp.compare(old,final)
        report["tracks"][lane]={"bestCheckpoint":str(model_file),"developmentWins":s["bestDevelopmentWins"],
            "totalDeals":sum(r["games"] for r in s["rounds"]),"decisions":sum(r["decisions"] for r in s["rounds"]),
            "rounds":s["rounds"],"final":final,"originalComparison":comparison,
            "engineOneSidedPairedP":exact(pair["sweeps"],pair["losses"])}
    if args.combined:
        finalfile=args.combined/("paired-"+old["seedSet"]+".json")
        devfile=args.combined/("paired-"+old["seedSet"].removesuffix("-holdout")+"-dev.json")
        while not finalfile.exists():
            time.sleep(5)
        blended=load(finalfile)
        dev=load(devfile)
        if blended["unfinished"] or dev["unfinished"]:raise ValueError("Unfinished blend evaluation")
        path=args.combined/"model.json"
        if hashlib.sha256(path.read_bytes()).hexdigest()!=blended["modelSha256"]:raise ValueError("Blend hash changed")
        pair=blended["pairScores"]
        report["tracks"]["combined"]={"bestCheckpoint":str(path),"developmentWins":dev["modelWins"],
            "final":blended,"originalComparison":comp.compare(old,blended),
            "engineOneSidedPairedP":exact(pair["sweeps"],pair["losses"])}
    # Select by common development performance, without using holdout scores as a tiebreaker.
    selected=max(report["tracks"],key=lambda lane:(report["tracks"][lane]["developmentWins"],lane=="self"))
    row=report["tracks"][selected]
    comparison=row["originalComparison"]
    report.update(selectedByDevelopment=selected,
        qualifiesForPromotion=row["engineOneSidedPairedP"]<.05/len(report["tracks"]) and comparison["oneSidedSignP"]<.05/len(report["tracks"]) and comparison["afterWins"]>comparison["beforeWins"])
    save(out/"report.json",report)
    print(json.dumps({l:(t.get("totalDeals",0),t["final"]["modelWins"],t["engineOneSidedPairedP"]) for l,t in report["tracks"].items()}))

if __name__=="__main__":main()
