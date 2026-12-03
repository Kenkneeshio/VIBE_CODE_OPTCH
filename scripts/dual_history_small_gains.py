"""Scheduled, observational 1v1 test of small policy gains on checkpoint-paired deals."""
import argparse
import gzip
import hashlib
import json
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from filelock import FileLock, Timeout

ROOT=Path(__file__).resolve().parents[1]
AUDIT="duel-small-gains-v1"
LOOKS=(90,180)
PAIRS=768
ALPHA=.0125
PYTHON_FILES=("dual_history_small_gains.py","dual_history_final.py","dual_history_rollouts.py","history_policy.py","buddy_target_prior.py")


def read(path):
    return json.loads(path.read_bytes())


def utc(t):
    return datetime.fromtimestamp(t,timezone.utc).isoformat(timespec="milliseconds")


def timestamp(iso):
    value=datetime.fromisoformat(iso)
    if value.tzinfo is None:raise ValueError("Audit requires an unambiguous epoch timestamp")
    return value.timestamp()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def signature(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(",",":")).encode()).hexdigest()


def publish(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(json.dumps(obj,indent=2,allow_nan=False)+"\n",encoding="utf8")
        for attempt in range(5):
            try:os.replace(tmp,path);return
            except PermissionError:
                if attempt==4:raise
                time.sleep(.05*(attempt+1))
    finally: tmp.unlink(missing_ok=True)


def plan_for(run,now):
    meta=read(run/"run.json")
    start=timestamp(meta["startedAt"])
    end=float(meta["endsUnix"])
    targets=[{"minutes":m,"atUnix":start+60*m,"atUTC":utc(start+60*m),
              "seed":f"independent-small-gains/v1/{meta['runId']}/minute-{m}"} for m in LOOKS]
    return {"version":AUDIT,"runId":meta["runId"],"startsUnix":start,"endsUnix":end,"looks":targets,
            "pairsPerLook":PAIRS,"oneSidedAlphaPerLook":ALPHA,"maximumFamilywiseAlpha":len(LOOKS)*ALPHA,
            "selection":"Earliest completed duel epoch at/after each clock time, regardless of score or promotion.",
            "test":"One-sided exact paired sign test on non-tied deals. Publish a conclusion only after all pairs.",
            "trainingUse":"Observational only. No promotion, optimizer update, replay ingestion or pooled final exam.",
            "registeredAtUnix":now,"registeredAtUTC":utc(now)}


def register(run,now):
    root=run/AUDIT
    root.mkdir(parents=True,exist_ok=True)
    planfile=root/"plan.json"
    expected=plan_for(run,now)
    if planfile.exists():
        plan=read(planfile)
        if any(expected[k]!=v for k,v in plan.items() if k not in ("registeredAtUnix","registeredAtUTC")) or set(plan)!=set(expected):
            raise ValueError("Already registered with a different run or analysis plan")
        return plan
    publish(planfile,expected)
    return expected


def first_eligible(run,look,end,now):
    if now<look["atUnix"]:return None
    candidates=[]
    for f in (run/"duel").glob("epoch-*/attempt-*/epoch.json"):
        m=read(f)
        if m["status"]!="complete":continue
        finish=timestamp(m["finishedAt"])
        if look["atUnix"]<=finish<=min(end,now):
            candidates.append((finish,m["epoch"],m["attempt"],f,m))
    if not candidates:return None
    *_,file,meta=min(candidates,key=lambda v:v[:3])
    return file,meta


def frozen_runtime(dest):
    """Snapshot Python scoring, the actual vendored rules engine and its full ES-module import closure."""
    imports=re.compile(r"""(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.\.?/[^"']+)["']""")
    resource=re.compile(r"""new URL\(\s*["'](\.\.?/[^"']+)["']\s*,""")
    pending=[ROOT/"scripts/dual-history-rollout.mjs",*(ROOT/"scripts"/p for p in PYTHON_FILES)]
    # Archived local policies use a dynamic file name in opai-policy-archive.mjs.
    pending.extend((ROOT/"data/policies").glob("*.json.gz"))
    files={}
    while pending:
        file=pending.pop().resolve()
        rel=file.relative_to(ROOT).as_posix()
        if rel in files:continue
        raw=file.read_bytes()
        target=dest/rel;target.parent.mkdir(exist_ok=True,parents=True);target.write_bytes(raw)
        files[rel]=hashlib.sha256(raw).hexdigest()
        if file.suffix==".mjs":
            js=raw.decode("utf8")
            pending.extend(file.parent/item for item in imports.findall(js)+resource.findall(js))
    return dict(sorted(files.items()))


def pin(run,plan,look,now,freeze=frozen_runtime):
    folder=run/AUDIT/f"minute-{look['minutes']}"
    pinfile=folder/"pin.json"
    if pinfile.exists():
        existing=read(pinfile)
        if existing["planSHA256"]!=signature(plan) or existing["look"]!=look:raise ValueError("Pinned look changed")
        return existing
    if now>=plan["endsUnix"]:return None
    entry=first_eligible(run,look,plan["endsUnix"],now)
    if entry is None:return None
    epoch_file,epoch=entry
    if epoch["format"]!="duel":raise ValueError("Expected a duel epoch")
    poolfile=run/"pools/duel-pool.json.gz"
    with gzip.open(poolfile,"rb") as f:raw=f.read()
    pool=json.loads(raw)
    if (pool["format"],pool["poolHash"],pool["encoder"],pool["rulesVersion"])!=(
        "duel",epoch["poolHash"],epoch["featureEncoder"],epoch["rulesVersion"]):
        raise ValueError("Pinned epoch and frozen rule/feature/deck manifest disagree")
    if not pool["decks"] or not pool.get("deckOrderHash"):raise ValueError("Incomplete frozen ordered-deck manifest")
    (folder/"pools").mkdir(parents=True,exist_ok=True)
    copied=folder/"pools/duel-pool.json.gz"
    with gzip.open(copied,"wb") as out:out.write(raw)
    parent=Path(epoch["champion"]["path"])
    if not parent.is_absolute():parent=run/"duel"/parent
    for src,name,wanted in [(parent,"incumbent.pt",epoch["champion"]["sha256"]),
                             (epoch_file.parent/"candidate.pt","challenger.pt",epoch["candidateSha256"])]:
        shutil.copyfile(src,folder/name)
        if sha(folder/name)!=wanted:raise ValueError(f"Wrong checkpoint lineage for {name}")
    frozen=freeze(folder/"implementation")
    obj={"planSHA256":signature(plan),"look":look,"epoch":epoch["epoch"],"attempt":epoch["attempt"],
         "epochFinishedAt":epoch["finishedAt"],"epochJournal":str(epoch_file),"epochJournalSHA256":sha(epoch_file),
         "trainingRevision":epoch["workerRevision"],"pinnedAtUTC":utc(now),
         "incumbent":{"file":"incumbent.pt","sha256":epoch["champion"]["sha256"],"version":epoch["champion"]["version"]},
         "challenger":{"file":"challenger.pt","sha256":epoch["candidateSha256"],"source":str(epoch_file.parent/"candidate.pt")},
         "poolGzipSHA256":sha(copied),"poolManifestSHA256":hashlib.sha256(raw).hexdigest(),
         "poolHash":pool["poolHash"],"rulesVersion":pool["rulesVersion"],"encoder":pool["encoder"],
         "deckOrderHash":pool["deckOrderHash"],"deckCount":len(pool["decks"]),"runtime":frozen}
    publish(pinfile,obj)
    return obj


def unseen_deals(size,look,pairs):
    """Independent deck and toss draws per pair, allowing normal mirror matches."""
    if size<1:raise ValueError("Empty deck pool")
    deals=[]
    for i in range(pairs):
        seed=f"{look['seed']}/paired-deal/{i}"
        rng=random.Random(hashlib.sha256((seed+"/roster-and-toss").encode()).digest())
        decks=[rng.randrange(size),rng.randrange(size)]
        first=rng.choice(("p1","p2"))
        for j,side in enumerate(("p1","p2")):
            deals.append({"id":f"pair{i:03}-{j}","seed":seed,"deckIndices":decks,"first":first,"pair":i,"candidateSide":side})
    return deals


def exact_paired_interval(counts,maximum,confidence=.95):
    """Conservative finite-sample mean interval allowing arbitrary dependence within a deal.

    For integer-valued X in [0,m], E[X]/m is the mean of P(X>=k) for k=1..m.
    Bonferroni-adjusted exact binomial intervals jointly cover these proportions.
    """
    from scipy.stats import binomtest
    intervals=[binomtest(sum(c>=i for c in counts),len(counts)).proportion_ci(
                   confidence_level=1-(1-confidence)/maximum,method="exact") for i in range(1,maximum+1)]
    return [sum(ci[n] for ci in intervals)/maximum for n in (0,1)]


def evidence(rows,plan,look):
    from collections import defaultdict
    from dual_history_final import paired_summary
    from scipy.stats import binomtest
    stats=paired_summary(rows,look["seed"])
    if stats["pairs"]!=plan["pairsPerLook"]:raise ValueError("Incomplete paired audit cannot produce evidence")
    pos,neg=stats["pairWins"],stats["pairLosses"]
    p=binomtest(pos,pos+neg,.5,alternative="greater").pvalue if pos+neg else 1.
    ci=binomtest(pos,pos+neg).proportion_ci(confidence_level=.975,method="exact") if pos+neg else (0.,1.)
    if abs(p-stats["pairedOneSidedP"])>1e-10:raise ValueError("Exact sign-test implementations disagree")
    before=plan["registeredAtUnix"]<=look["atUnix"]
    direction=stats["score"]>.5 and p<=plan["oneSidedAlphaPerLook"]
    counts=defaultdict(lambda:[0,0])
    for row in rows:
        won=row["winner"]==row["candidateSide"]
        draw=row["winner"].lower()=="draw"
        counts[row["seed"]][0]+=int(won)
        counts[row["seed"]][1]+=2*int(won)+int(draw)
    return {"games":stats["games"],"pairs":stats["pairs"],"wins":stats["wins"],"losses":stats["losses"],"draws":stats["draws"],
            "winRate":stats["winRate"],"winFraction":[stats["wins"],stats["games"]],"scoreRate":stats["score"],
            "scoreFraction":[2*stats["wins"]+stats["draws"],2*stats["games"]],"pairedScore95Bootstrap":stats["pairedScore95Bootstrap"],
            "pairedWinRate95ExactConservative":exact_paired_interval([c[0] for c in counts.values()],2),
            "pairedScore95ExactConservative":exact_paired_interval([c[1] for c in counts.values()],4),
            "exactRateIntervalMethod":"Simultaneous Clopper–Pearson bounds for the cumulative counts of wins or score per independent deal.",
            "pairedScoreIntervalMethod":stats["intervalMethod"],"pairedWins":pos,"pairedLosses":neg,"pairedTies":stats["pairTies"],
            "discordantPairs":pos+neg,"discordantChallengerFraction":pos/(pos+neg) if pos+neg else None,
            "discordantExact97p5Interval":list(ci),"challengerOneSidedP":float(p),"incumbentOneSidedP":stats["founderOneSidedP"],
            "registeredBeforeLook":before,"thresholdMet":bool(direction),"confirmedAtPrespecifiedAlpha":bool(before and direction),
            "alpha":plan["oneSidedAlphaPerLook"],"effectVsEqualScore":stats["score"]-.5}


def low_priority():
    if os.name=="nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x4000)


def audit_look(folder,workers,inflight):
    import torch
    from dual_history_rollouts import Inference,RulesWorker,TimeLimit,run_games,stable_seed
    from history_policy import choose_batch,load_policy
    plan=read(folder.parent/"plan.json");entry=read(folder/"pin.json");look=entry["look"]
    if entry["planSHA256"]!=signature(plan):raise ValueError("Changed audit plan")
    end=plan["endsUnix"]
    if time.time()>=end:return
    engine=folder/"implementation"
    for name,h in entry["runtime"].items():
        if sha(engine/name)!=h:raise ValueError("Frozen executable changed: "+name)
    for which in ("incumbent","challenger"):
        ck=entry[which]
        if sha(folder/ck["file"])!=ck["sha256"]:raise ValueError("Frozen "+which+" changed")
    if sha(folder/"pools/duel-pool.json.gz")!=entry["poolGzipSHA256"]:raise ValueError("Frozen deck manifest changed")
    schedule=unseen_deals(entry["deckCount"],look,plan["pairsPerLook"])
    identity={"pinSHA256":sha(folder/"pin.json"),"scheduleSHA256":signature(schedule),"games":len(schedule)}
    matchfile=folder/"schedule.json"
    if matchfile.exists() and read(matchfile)!={"identity":identity,"games":schedule}:raise ValueError("Changed deals or pinned checkpoints")
    if not matchfile.exists():publish(matchfile,{"identity":identity,"games":schedule})
    game_dir=folder/"games"; work=folder/"rules";work.mkdir(exist_ok=True)
    torch.set_num_threads(1);torch.set_num_interop_threads(1)
    models=[load_policy(folder/entry[k]["file"],"duel") for k in ("incumbent","challenger")]
    pool=[];broker=Inference(choose_batch,stable_seed(look["seed"]))
    counter=[len(list(game_dir.glob("*.json.gz")))]
    initial_count=counter[0];monitor_started=time.monotonic()
    tick=[0.];lock=threading.Lock()
    def progress(_):
        with lock:
            counter[0]+=1
            if time.monotonic()-tick[0]>=5:
                rate=(counter[0]-initial_count)/max(.001,time.monotonic()-monitor_started)
                publish(folder/"progress.json",{"status":"running","finishedGames":counter[0],"scheduled":len(schedule),
                        "gamesPerMinute":round(60*rate,2),"estimatedRemainingSeconds":round((len(schedule)-counter[0])/rate),
                        "atUTC":utc(time.time())})
                tick[0]=time.monotonic()
    try:
        for i in range(workers):pool.append(RulesWorker(engine,work,"duel",i))
        p=pool[0].request({"op":"pool","format":"duel"})
        if any(p.get(k)!=entry[k] for k in ("poolHash","deckOrderHash","rulesVersion","encoder")):
            raise ValueError("Worker differs from the pinned pool")
        try: rows=run_games(pool,inflight,schedule,*models,broker,game_dir,end,threading.Event(),progress)
        except TimeLimit:
            publish(folder/"progress.json",{"status":"deadline","finishedGames":len(list(game_dir.glob("*.json.gz"))),
                    "scheduled":len(schedule),"atUTC":utc(time.time())})
            return
        trace_hashes={}
        for row,spec in zip(rows,sorted(schedule,key=lambda g:g["id"]),strict=True):
            file=game_dir/(spec["id"]+".json.gz")
            with gzip.open(file,"rb") as f: trace=json.load(f)
            if any(trace.get(k)!=v for k,v in spec.items()) or any(trace.get(k)!=entry[k] for k in ("poolHash","rulesVersion","encoder","deckOrderHash")):
                raise ValueError("Observed deal differs from schedule or pool")
            if trace["format"]!="duel" or len(trace["trace"])!=trace["moves"] or trace["winner"]!=row["winner"]:
                raise ValueError("Incomplete terminal replay")
            trace_hashes[file.name]=sha(file)
        metrics=evidence(rows,plan,look)
        publish(folder/"traces.json",trace_hashes)
        publish(folder/"results.json",{"status":"complete","modelPromotion":False,"paidCalls":0,**identity,
                "traceIndexSHA256":sha(folder/"traces.json"),"metrics":metrics,"finishedAtUTC":utc(time.time())})
        publish(folder/"progress.json",{"status":"complete","finishedGames":len(rows),"scheduled":len(schedule),"atUTC":utc(time.time())})
    finally:
        for w in pool:w.close()
        broker.close()


def supervise(run,workers,inflight,poll,register_only=False):
    root=run/AUDIT;root.mkdir(parents=True,exist_ok=True)
    with FileLock(str(root/"schedule.lock"),timeout=0):
        plan=register(run,time.time())
        if register_only:return
        child=None;log=None;active=None;attempts={}
        try:
            while True:
                now=time.time();pending=[];states=[]
                if child and child.poll() is not None:
                    if child.returncode:
                        attempts[active]=attempts.get(active,0)+1
                        if attempts[active]>=3:
                            publish(active/"failure.json",{"atUTC":utc(now),"attempts":3,"exitCode":child.returncode,
                                    "reason":"Worker failed on the same pinned deals three times. See audit.log."})
                    log.close();child=log=active=None
                for look in plan["looks"]:
                    folder=root/f"minute-{look['minutes']}"
                    entry=pin(run,plan,look,now)
                    result=folder/"results.json"
                    if result.is_file():
                        got=read(result)
                        if got["pinSHA256"]!=sha(folder/"pin.json"):raise ValueError("Result belongs to a different pin")
                        states.append({"look":look["minutes"],"status":"complete","metrics":got["metrics"]})
                    elif entry:
                        failed=(folder/"failure.json").is_file()
                        states.append({"look":look["minutes"],"epoch":entry["epoch"],"status":"failed" if failed else "deadline" if now>=plan["endsUnix"] else "pinned",
                                       "finishedGames":len(list((folder/"games").glob("*.json.gz")))})
                        if not failed:pending.append(folder)
                    else:
                        states.append({"look":look["minutes"],"status":"deadline" if now>=plan["endsUnix"] else "awaiting epoch"})
                publish(root/"status.json",{"runId":plan["runId"],"planSHA256":signature(plan),"atUTC":utc(now),"looks":states,
                                           "promotion":False,"paidCalls":0})
                if now>=plan["endsUnix"] and child:
                    child.wait()
                    continue
                if now>=plan["endsUnix"] or all(s["status"] in ("complete","failed") for s in states):
                    return
                if not child and pending:
                    active=pending[0]
                    try:
                        with FileLock(str(active/"worker.lock"),timeout=0):pass
                    except Timeout:
                        time.sleep(min(poll,max(.01,plan["endsUnix"]-now)))
                        continue
                    script=active/"implementation/scripts/dual_history_small_gains.py"
                    log=(active/"audit.log").open("ab")
                    child=subprocess.Popen([sys.executable,"-u",str(script),"--pinned-look",str(active),"--workers",str(workers),
                                            "--in-flight",str(inflight)],cwd=active/"implementation",stdout=log,stderr=subprocess.STDOUT,
                        creationflags=getattr(subprocess,"BELOW_NORMAL_PRIORITY_CLASS",0)|getattr(subprocess,"CREATE_NO_WINDOW",0))
                time.sleep(min(poll,max(.01,plan["endsUnix"]-now)))
        finally:
            if log:log.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--run",type=Path)
    group.add_argument("--pinned-look",type=Path,help=argparse.SUPPRESS)
    parser.add_argument("--workers",type=int,choices=(1,2),default=1)
    parser.add_argument("--in-flight",type=int,choices=range(4,17),default=12)
    parser.add_argument("--poll-seconds",type=int,choices=range(2,61),default=10)
    parser.add_argument("--register-only",action="store_true")
    args=parser.parse_args()
    low_priority()
    if args.run:supervise(args.run.resolve(),args.workers,args.in_flight,args.poll_seconds,args.register_only)
    else:
        try:
            with FileLock(str(args.pinned_look/"worker.lock"),timeout=0):
                audit_look(args.pinned_look.resolve(),args.workers,args.in_flight)
        except Timeout:
            # A previous scheduler may have exited while the independent child
            # still owns this exact frozen evaluation.
            pass
