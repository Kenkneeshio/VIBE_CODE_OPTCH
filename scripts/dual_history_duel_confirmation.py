"""Register one fresh confirmation for the 180-minute duel challenger and attest its result."""
import argparse
import gzip
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from filelock import FileLock
from dual_history_small_gains import AUDIT,ALPHA,PAIRS,low_priority,publish,read,sha,signature,unseen_deals,utc

NAME="duel-promotion-confirmation-v1"
SOURCE_LOOK=180


def exact_counts(games):
    """Compute the paired sign test from verified raw terminal winners, independent of the reporting code."""
    groups={}
    w=l=d=0
    for spec,winner in games:
        if winner not in ("p1","p2","draw","DRAW"):raise ValueError("Missing terminal duel winner")
        a,b=groups.setdefault(spec["seed"],([],[]))
        a.append(spec["candidateSide"])
        won=winner==spec["candidateSide"]
        draw=winner.lower()=="draw"
        w+=won;d+=draw;l+=not(won or draw)
        b.append(0 if draw else 1 if won else -1)
    if any(sorted(s)!=["p1","p2"] for s,x in groups.values()):raise ValueError("Incomplete controller swaps")
    pos=sum(sum(x)>0 for _,x in groups.values())
    neg=sum(sum(x)<0 for _,x in groups.values())
    n=pos+neg;p=sum(math.comb(n,i) for i in range(pos,n+1))/2**n
    return {"games":w+l+d,"pairs":len(groups),"wins":w,"losses":l,"draws":d,"pairWins":pos,"pairLosses":neg,
            "pairSplits":len(groups)-n,"score":(w+d*.5)/(w+l+d),"pairedOneSidedP":p}


def check_results(folder,pin,schedule):
    result=read(folder/"results.json")
    if result["status"]!="complete" or result["pinSHA256"]!=sha(folder/"pin.json") or result["scheduleSHA256"]!=signature(schedule):
        raise ValueError("Completed results do not match frozen pin and schedule")
    if result["games"]!=len(schedule) or sha(folder/"traces.json")!=result["traceIndexSHA256"]:
        raise ValueError("Incomplete result or changed trace index")
    expected={"identity":{"pinSHA256":sha(folder/"pin.json"),"scheduleSHA256":signature(schedule),"games":len(schedule)},"games":schedule}
    if read(folder/"schedule.json")!=expected:raise ValueError("Original assignments changed")
    index=read(folder/"traces.json")
    if set(index)!={g["id"]+".json.gz" for g in schedule}:raise ValueError("Missing or unassigned trace")
    games=[];versions=set()
    for spec in schedule:
        name=spec["id"]+".json.gz";f=folder/"games"/name
        if sha(f)!=index[name]:raise ValueError("Archived game bytes differ from frozen index: "+name)
        with gzip.open(f,"rb") as stream:game=json.load(stream)
        if game.get("format")!="duel" or any(game.get(k)!=v for k,v in spec.items()) or any(
               game.get(k)!=pin[k] for k in ("encoder","rulesVersion","poolHash","deckOrderHash")):
            raise ValueError("Wrong frozen parent/candidate assignment, deal, pool or rules")
        trace=game["trace"]
        if not trace or len(trace)!=game["moves"] or game["decisions"] or any(
                step["revision"]!=i or step["seat"] not in ("p1","p2") or not 0<=step["choice"]<step["legal"] for i,step in enumerate(trace)):
            raise ValueError("Incomplete or invalid legal-action transcript")
        versions.add(game.get("policyMenuVersion",0))
        games.append((spec,game["winner"]))
    if len(versions)!=1:raise ValueError("Inconsistent policy menu version")
    stats=exact_counts(games);m=result["metrics"]
    if any(stats[k]!=m[j] for k,j in (("games","games"),("pairs","pairs"),("wins","wins"),("losses","losses"),("draws","draws"),
            ("pairWins","pairedWins"),("pairLosses","pairedLosses"),("pairSplits","pairedTies"))) or abs(stats["score"]-m["scoreRate"])>1e-12 or not math.isclose(
            stats["pairedOneSidedP"],m["challengerOneSidedP"],rel_tol=1e-9,abs_tol=1e-15):
        raise ValueError("Published result disagrees with archived terminal outcomes")
    return stats,result,versions.pop()


def source(run):
    policy=read(run/"run.json")
    src=run/AUDIT/"minute-180"
    plan=read(src.parent/"plan.json");entry=read(src/"pin.json")
    if (plan["runId"],plan["pairsPerLook"],plan["oneSidedAlphaPerLook"])!=(policy["runId"],PAIRS,ALPHA) or (
        entry["look"]["minutes"]!=SOURCE_LOOK or entry["planSHA256"]!=signature(plan) or
        entry["look"] not in plan["looks"] or plan["registeredAtUnix"]>entry["look"]["atUnix"]):
        raise ValueError("Expected the prescheduled 180-minute audit for this run")
    return policy,src,plan,entry


def current_incumbent(run,expected):
    pointer=read(run/"duel/champion.json")
    file=Path(pointer["path"])
    if not file.is_absolute():file=run/"duel"/file
    if pointer["sha256"]!=expected or sha(file)!=expected:raise ValueError("Current duel incumbent has changed")


def checked_copy(src,dest,expected):
    dest.parent.mkdir(parents=True,exist_ok=True)
    if dest.is_file():
        if sha(dest)!=expected:raise ValueError("Frozen copy changed: "+str(dest))
    else:
        temp=dest.with_suffix(dest.suffix+".part")
        try:
            shutil.copyfile(src,temp)
            if sha(temp)!=expected:raise ValueError("Source hash changed: "+str(src))
            os.replace(temp,dest)
        finally:temp.unlink(missing_ok=True)


def register(run):
    root=run/NAME;folder=root/"confirmation"
    policy,src,_,entry=source(run)
    current_incumbent(run,entry["incumbent"]["sha256"])
    if time.time()>=policy["endsUnix"]:raise TimeoutError("Training deadline reached")
    audit_schedule=unseen_deals(entry["deckCount"],entry["look"],PAIRS)
    stats,result,menu=check_results(src,entry,audit_schedule)
    if stats["score"]<=.5 or stats["pairedOneSidedP"]>ALPHA or not result["metrics"]["confirmedAtPrespecifiedAlpha"]:
        raise ValueError("The source audit did not pass its prespecified threshold")
    planfile=root/"plan.json"
    old=read(planfile) if planfile.is_file() else None
    registered=old["registeredAtUnix"] if old else time.time()
    seed=f"independent-duel-promotion-confirmation/v1/{policy['runId']}/look-180"
    plan={"version":NAME,"runId":policy["runId"],"format":"duel","sourceLook":SOURCE_LOOK,
          "registration":"One fixed-sample test, 768 entirely new controller-swapped deals; one-sided sign-test p <= .0125 and score > .50.",
          "oneSidedAlphaPerLook":ALPHA,"pairsPerLook":PAIRS,"registeredAtUnix":registered,"registeredAtUTC":utc(registered),
          "endsUnix":policy["endsUnix"],"seed":seed,"incumbentSHA256":entry["incumbent"]["sha256"],
          "challengerSHA256":entry["challenger"]["sha256"],"auditPinSHA256":sha(src/"pin.json"),
          "auditResultsSHA256":sha(src/"results.json"),"auditPlanSHA256":sha(src.parent/"plan.json"),
          "auditMenuVersion":menu,"sourceRuntimeSignature":signature(entry["runtime"]),
          "policy":"Only this new complete outcome can qualify a receipt. Supervisor owns checkpoint adoption. No training rows or paid calls."}
    if old and old!=plan:raise ValueError("Existing confirmation registration differs from this exact audit and lineage")
    if not old:
        if (folder/"games").exists():raise ValueError("Unregistered games already present")
        publish(planfile,plan)
    for ck in ("incumbent","challenger"):
        f=entry[ck]["file"]
        if f!=ck+".pt":raise ValueError("Unrecognized checkpoint filename")
        checked_copy(src/f,folder/f,entry[ck]["sha256"])
    pool=Path("pools/duel-pool.json.gz")
    checked_copy(src/pool,folder/pool,entry["poolGzipSHA256"])
    for name,digest in entry["runtime"].items():
        part=Path(name)
        if part.is_absolute() or ".." in part.parts:raise ValueError("Invalid frozen file path")
        checked_copy(src/"implementation"/part,folder/"implementation"/part,digest)
    code=root/"confirmation-gate.py"
    if not code.exists():checked_copy(Path(__file__),code,sha(Path(__file__)))
    look={"seed":seed,"minutes":SOURCE_LOOK,"atUnix":registered,"atUTC":utc(registered)}
    pinned={**entry,"look":look,"planSHA256":signature(plan),"auditPinSHA256":plan["auditPinSHA256"],
            "auditResultsSHA256":plan["auditResultsSHA256"],"pinnedAtUTC":utc(registered),"gateSourceSHA256":sha(code)}
    pinfile=folder/"pin.json"
    if pinfile.exists() and read(pinfile)!=pinned:raise ValueError("Pinned confirmation changed")
    if not pinfile.exists():publish(pinfile,pinned)
    schedule=unseen_deals(pinned["deckCount"],look,PAIRS)
    seeds={g["seed"] for g in schedule}
    if len(seeds)!=PAIRS or any(seeds.intersection(x["seed"] for x in read(f)["games"]) for f in src.parent.glob("minute-*/schedule.json")):
        raise ValueError("Confirmation reuses an audit deal")
    assignment={"identity":{"pinSHA256":sha(pinfile),"scheduleSHA256":signature(schedule),"games":len(schedule)},"games":schedule}
    if (folder/"schedule.json").is_file():
        if read(folder/"schedule.json")!=assignment:raise ValueError("Confirmation schedule changed")
    else:publish(folder/"schedule.json",assignment)
    return folder


def receipt_data(run,require_current):
    policy,src,_,source_pin=source(run)
    root=run/NAME;folder=root/"confirmation"
    plan=read(root/"plan.json");entry=read(folder/"pin.json")
    expected_seed=f"independent-duel-promotion-confirmation/v1/{policy['runId']}/look-180"
    if (plan["version"],plan["format"],plan["runId"],plan["pairsPerLook"],plan["oneSidedAlphaPerLook"],plan["sourceLook"],
            plan["seed"],plan["endsUnix"])!=(NAME,"duel",policy["runId"],PAIRS,ALPHA,SOURCE_LOOK,expected_seed,policy["endsUnix"]):
        raise ValueError("Wrong registered promotion test")
    if entry["planSHA256"]!=signature(plan) or entry["look"]["seed"]!=plan["seed"] or entry["look"]["atUnix"]!=plan["registeredAtUnix"]:
        raise ValueError("Wrong confirmation schedule registration")
    for field,file in [("auditPinSHA256",src/"pin.json"),("auditResultsSHA256",src/"results.json"),("auditPlanSHA256",src.parent/"plan.json")]:
        if plan[field]!=sha(file):raise ValueError("Source audit changed")
    if any(entry[k]!=source_pin[k] for k in ("epoch","attempt","incumbent","challenger","rulesVersion","encoder","poolHash",
                                               "deckOrderHash","poolGzipSHA256","poolManifestSHA256","deckCount","runtime","trainingRevision")):
        raise ValueError("Source and confirmation use different models, rules, features or decks")
    if any(entry[field]!=plan[field] for field in ("auditPinSHA256","auditResultsSHA256")) or sha(root/"confirmation-gate.py")!=entry["gateSourceSHA256"]:
        raise ValueError("Promotion test source or gate changed")
    if signature(entry["runtime"])!=plan["sourceRuntimeSignature"]:raise ValueError("Engine provenance changed")
    for name,h in entry["runtime"].items():
        if sha(folder/"implementation"/name)!=h:raise ValueError("Frozen comparison code changed")
    for ck in ("incumbent","challenger"):
        if sha(folder/(ck+".pt"))!=plan[ck+"SHA256"] or entry[ck]["sha256"]!=plan[ck+"SHA256"]:raise ValueError("Frozen model changed")
    if sha(folder/"pools/duel-pool.json.gz")!=entry["poolGzipSHA256"]:raise ValueError("Frozen deck manifest changed")
    if require_current:current_incumbent(run,plan["incumbentSHA256"])
    schedule=unseen_deals(entry["deckCount"],entry["look"],PAIRS)
    stat,result,menu=check_results(folder,entry,schedule)
    if menu!=plan["auditMenuVersion"]:raise ValueError("Confirmation used different legal action menus")
    return {"schema":NAME,"runId":policy["runId"],"format":"duel","sourceLook":SOURCE_LOOK,"alpha":ALPHA,
            **stat,"qualified":stat["games"]==2*PAIRS and stat["pairs"]==PAIRS and stat["score"]>.5 and stat["pairedOneSidedP"]<=ALPHA,
            "incumbentSHA256":plan["incumbentSHA256"],"challengerSHA256":plan["challengerSHA256"],
            "checkpointPath":str((folder/"challenger.pt").resolve()),"auditPinSHA256":plan["auditPinSHA256"],
            "auditResultsSHA256":plan["auditResultsSHA256"],"planSHA256":sha(root/"plan.json"),"pinSHA256":sha(folder/"pin.json"),
            "scheduleSHA256":result["scheduleSHA256"],"traceIndexSHA256":result["traceIndexSHA256"],"resultsSHA256":sha(folder/"results.json"),
            "poolHash":entry["poolHash"],"deckOrderHash":entry["deckOrderHash"],"rulesVersion":entry["rulesVersion"],
            "encoder":entry["encoder"],"policyMenuVersion":menu,"sourceRuntimeSignature":plan["sourceRuntimeSignature"],
            "gateSourceSHA256":entry["gateSourceSHA256"],"finishedAtUTC":result["finishedAtUTC"],"paidCalls":0}


def verify_receipt(run,require_current=True):
    run=Path(run).resolve()
    claim=read(run/NAME/"receipt.json")
    actual=receipt_data(run,require_current)
    if claim!=actual:raise ValueError("Confirmation receipt disagrees with frozen evidence")
    return actual


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",type=Path,required=True)
    parser.add_argument("--workers",type=int,choices=(1,2),default=2)
    parser.add_argument("--in-flight",type=int,choices=range(4,17),default=12)
    actions=parser.add_mutually_exclusive_group()
    actions.add_argument("--register-only",action="store_true");actions.add_argument("--verify-only",action="store_true")
    args=parser.parse_args();low_priority()
    run=args.run.resolve();root=run/NAME;root.mkdir(parents=True,exist_ok=True)
    with FileLock(str(root/"registration.lock"),timeout=0):
        if args.verify_only or (root/"receipt.json").is_file():
            print(json.dumps(verify_receipt(run),indent=2));return
        folder=root/"confirmation"
        if not (folder/"results.json").is_file():
            folder=register(run)
            print("Registered",root/"plan.json",flush=True)
            if args.register_only:return
            script=folder/"implementation/scripts/dual_history_small_gains.py"
            subprocess.run([sys.executable,"-u",str(script),"--pinned-look",str(folder),"--workers",str(args.workers),
                            "--in-flight",str(args.in_flight)],cwd=folder/"implementation",check=True,
                    creationflags=getattr(subprocess,"BELOW_NORMAL_PRIORITY_CLASS",0)|getattr(subprocess,"CREATE_NO_WINDOW",0))
        if not (folder/"results.json").is_file():
            print("Incomplete at deadline or independent worker still running; no receipt issued.");return
        receipt=receipt_data(run,True)
        publish(root/"receipt.json",receipt)
        print(json.dumps(receipt,indent=2))


if __name__=="__main__":main()
