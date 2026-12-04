"""Run the pre-registered independent exam of two native throughput-trial candidates."""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from filelock import FileLock


def file_sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def prepare(campaign,seed=None,pairs=128,workers=4):
    """Register the selection rule and frozen pools before any test games."""
    work=campaign/"strength";work.mkdir(exist_ok=True)
    planfile=work/"plan.json"
    configfile=campaign/"config.json";runtime=campaign/"candidate.json"
    cfg=json.loads(configfile.read_bytes())
    if planfile.is_file():
        old=json.loads(planfile.read_bytes())
        if (old["configSHA256"],old["candidateRuntimeManifestSHA256"],old["pairsPerFormat"],old["workersPerFormat"])!=(
            file_sha(configfile),file_sha(runtime),pairs,workers) or (seed is not None and seed!=old["seed"]):
            raise ValueError("Already registered with a different config, runtime, seed, pair count or worker count")
        return planfile
    if any((work/s).exists() for s in ("results.json","assignments.json","duel","buddy")):
        raise ValueError("Cannot preregister a campaign that already has evaluation artifacts")
    plan={"version":"dual-native-strength-v1","registeredAtUTC":datetime.now(timezone.utc).isoformat(),
          "seed":seed or f"dual-native-strength/{campaign.name}/v1","pairsPerFormat":pairs,"workersPerFormat":workers,
          "candidateSelector":"First epoch, first attempt, native optimized run; both models are candidates independently of their training gate.",
          "nativeRun":"candidate-native/run","runtime":"candidate","modelVersion":cfg["modelVersion"],
          "configSHA256":file_sha(configfile),"candidateRuntimeManifestSHA256":file_sha(runtime),"lanes":{},
          "analysis":"Controller-swapped deals; exact two-sided sign tests on informative pairs, whole-deal 95% bootstrap intervals, Holm correction across formats.",
          "stopping":"All scheduled games per format; no interim selection, training or promotion."}
    for lane in ("duel","buddy"):
        parent=campaign/f"frozen/{lane}.pt";poolfile=campaign/f"frozen/{lane}-pool.json.gz"
        before=cfg["models"][lane];parent_sha=file_sha(parent);pool_sha=file_sha(poolfile)
        if (parent_sha,pool_sha)!=(before["sha256"],before["poolSHA256"]):raise ValueError("Campaign parent or pool changed")
        pool=json.loads(gzip.decompress(poolfile.read_bytes()))
        if pool["format"]!=lane or not pool["decks"]:raise ValueError("Unusable frozen deck pool")
        plan["lanes"][lane]={"candidatePath":f"candidate-native/run/{lane}/epoch-0001/attempt-1/candidate.pt",
            "parentPath":parent.relative_to(campaign).as_posix(),"parentSHA256":parent_sha,"parentVersion":before["version"],
            "poolPath":poolfile.relative_to(campaign).as_posix(),"poolGzipSHA256":pool_sha,"deckCount":len(pool["decks"]),
            **{k:pool[k] for k in ("poolHash","deckOrderHash","rulesVersion","encoder")}}
    tmp=planfile.with_suffix(".tmp")
    tmp.write_text(json.dumps(plan,indent=2)+"\n",encoding="utf8");os.replace(tmp,planfile)
    return planfile


def configure_runtime(campaign,plan):
    configfile=campaign/"config.json";manifest=campaign/"candidate.json"
    if file_sha(manifest)!=plan["candidateRuntimeManifestSHA256"] or file_sha(configfile)!=plan["configSHA256"]:
        raise ValueError("Frozen benchmark configuration changed")
    cfg=json.loads(manifest.read_bytes());runtime=campaign/plan["runtime"]
    for file,expected in cfg["overlays"].items():
        path=runtime/file
        same=not os.path.lexists(path) if expected is None else path.is_file() and file_sha(path)==expected
        if not same:raise ValueError("Changed candidate runtime entry: "+file)
    for key in list(os.environ):
        if key.startswith("OPAI_HISTORY_"):del os.environ[key]
    os.environ.update(cfg.get("env",{}))
    return json.loads(configfile.read_bytes())["modelVersion"]


def run(campaign,names_only=False):
    work=campaign/"strength";planfile=work/"plan.json"
    plan=json.loads(planfile.read_bytes())
    model_version=configure_runtime(campaign,plan)
    # The original learner/rollout and evaluator are loaded from the frozen
    # candidate runtime. Workspace development cannot change this comparison.
    sys.path.insert(0,str(campaign/plan["runtime"]/"scripts"))
    import dual_history_final as ev
    if ev.ROOT!=(campaign/plan["runtime"]).resolve():raise ValueError("Wrong comparison runtime")
    trial=ev.read(campaign/"candidate-native/result.json")
    if (trial["mode"],trial["source"])!=("native","candidate"):raise ValueError("Native candidate trial must complete first")
    pools=work/"pools";pools.mkdir(exist_ok=True)
    specs={};schedules={};checkpoints={};names={}
    for lane,item in plan["lanes"].items():
        cp=trial["lanes"][lane]["checkpoint"]
        candidate=(campaign/item["candidatePath"]).resolve();parent=campaign/item["parentPath"]
        epoch=ev.read(candidate.parent/"epoch.json")
        if epoch["status"]!="complete" or epoch["candidateSha256"]!=ev.sha(candidate) or epoch["champion"]["sha256"]!=item["parentSHA256"]:
            raise ValueError("Native epoch does not bind the preselected model")
        if ev.sha(Path(cp["path"]))!=ev.sha(candidate) or ev.sha(candidate)!=cp["sha256"] or ev.sha(parent)!=item["parentSHA256"] or cp["parentSha256"]!=ev.sha(parent):
            raise ValueError("Native candidate does not match its preselected parent and path")
        suffix={"duel":"1v1","buddy":"Buddy"}[lane]
        export=campaign/"candidate-native"/f"{model_version}-{suffix}.pt"
        if ev.sha(export)!=cp["sha256"]:raise ValueError("Named native export differs from the registered candidate")
        p=campaign/item["poolPath"]
        if ev.sha(p)!=item["poolGzipSHA256"]:raise ValueError("Frozen pool changed")
        dest=pools/p.name
        if dest.exists():
            if ev.sha(dest)!=ev.sha(p):raise ValueError("Archived test pool changed")
        else:shutil.copyfile(p,dest)
        livepool=campaign/plan["nativeRun"]/"pools"/p.name
        native=json.loads(gzip.decompress(livepool.read_bytes()))
        if any(native[k]!=item[k] for k in ("poolHash","deckOrderHash","encoder","rulesVersion")) or len(native["decks"])!=item["deckCount"]:
            raise ValueError("Training and held-out deck pools differ")
        candidate_id={"path":str(candidate),"sha256":ev.sha(candidate),"version":export.stem}
        parent_id={"path":str(parent),"sha256":ev.sha(parent),"version":item["parentVersion"]}
        names[lane]={"displayName":export.stem,"exportPath":str(export),"candidateSHA256":cp["sha256"],
                     "parentDisplayName":item["parentVersion"],"parentSHA256":item["parentSHA256"]}
        specs[lane]={"format":lane,"champion":candidate_id,"founder":parent_id,**{k:item[k] for k in ("deckCount","poolHash","deckOrderHash","rulesVersion","encoder")}}
        checkpoints[lane]={"candidate":candidate_id,"parent":parent_id}
        schedules[lane]=ev.arena(lane,item["deckCount"],plan["seed"]+"/"+lane,"final",plan["pairsPerFormat"])
    frozen={"planSHA256":ev.sha(planfile),"nativeMetricsSHA256":ev.sha(campaign/"candidate-native/result.json"),
            "checkpoints":checkpoints,"schedules":schedules}
    assignment=work/"assignments.json"
    if assignment.is_file():
        existing=ev.read(assignment)
        # Older receipts recorded a synthetic display alias. A label correction
        # can preserve their bytes only when all model hashes, paths and deals agree.
        for lane in checkpoints:
            existing["checkpoints"][lane]["candidate"]["version"]=checkpoints[lane]["candidate"]["version"]
        if existing!=frozen:raise ValueError("Existing checkpoints or deals differ")
    if not assignment.is_file():ev.write(assignment,frozen)
    resultfile=work/"results.json"
    def record_names():
        completed=ev.read(resultfile)
        if not completed["complete"] or completed["planSHA256"]!=ev.sha(planfile) or completed["assignmentsSHA256"]!=ev.sha(assignment):
            raise ValueError("Completed exam does not match this registered campaign")
        for lane,details in names.items():
            if completed["lanes"][lane]["candidate"]["sha256"]!=details["candidateSHA256"] or completed["lanes"][lane]["parent"]["sha256"]!=details["parentSHA256"]:
                raise ValueError("Result belongs to different model bytes")
        sidecar={"modelVersion":model_version,"planSHA256":ev.sha(planfile),"assignmentsSHA256":ev.sha(assignment),
                 "resultsSHA256":ev.sha(resultfile),"nativeMetricsSHA256":frozen["nativeMetricsSHA256"],"lanes":names}
        dest=work/"model-names.json"
        if dest.exists() and ev.read(dest)!=sidecar:raise ValueError("Verified name map has changed")
        if not dest.exists():ev.write(dest,sidecar)
    if resultfile.is_file():
        record_names();return
    if names_only:raise ValueError("A completed exam is required for a name-only verification")
    ev.torch.set_num_threads(1);ev.torch.set_num_interop_threads(1)
    broker=ev.Inference(ev.choose_batch,ev.stable_seed(plan["seed"]))
    result={}
    started=time.perf_counter()
    try:
        with ThreadPoolExecutor(max_workers=2) as ex:
            jobs={l:ex.submit(ev.evaluate_lane,spec,work,plan["seed"],plan["pairsPerFormat"],plan["workersPerFormat"],broker) for l,spec in specs.items()}
            for lane,job in jobs.items():
                rep=job.result()
                if rep["gamesPlayed"]!=2*plan["pairsPerFormat"] or rep["scheduleSHA256"]!=ev.fingerprint(schedules[lane]):
                    raise ValueError("Incomplete paired schedule")
                stats=rep["metrics"]
                stats["candidateOneSidedP"]=stats.pop("championOneSidedP")
                stats["parentOneSidedP"]=stats.pop("founderOneSidedP")
                for k in ("champion","founder"):rep.pop(k)
                rep.update(checkpoints[lane]);result[lane]=rep
    finally:broker.close()
    order=sorted(result,key=lambda l:result[l]["metrics"]["twoSidedP"])
    running=0.
    for i,lane in enumerate(order):
        metric=result[lane]["metrics"]
        running=max(running,(len(order)-i)*metric["twoSidedP"])
        metric["holmAdjustedTwoSidedP"]=min(1.,running)
    report={"complete":True,"evaluatedAtUTC":datetime.now(timezone.utc).isoformat(),"plan":str(planfile),"planSHA256":ev.sha(planfile),
            "assignmentsSHA256":ev.sha(assignment),"seconds":time.perf_counter()-started,"paidCalls":0,"promotions":0,
            "pairsPerFormat":plan["pairsPerFormat"],"seed":plan["seed"],"lanes":result}
    ev.write(resultfile,report);record_names()
    for lane,r in result.items():print(lane,json.dumps(r["metrics"]),flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("campaign",type=Path)
    modes=p.add_mutually_exclusive_group()
    modes.add_argument("--prepare",action="store_true",help="Register the native epoch and assignments policy before any strength games")
    modes.add_argument("--names-only",action="store_true",help="Verify exported display names against the existing immutable exam")
    p.add_argument("--seed",help="Fresh public seed for --prepare");p.add_argument("--pairs",type=int,default=128)
    p.add_argument("--workers",type=int,default=4)
    args=p.parse_args();campaign=args.campaign.resolve()
    if not 1<=args.pairs<=1024 or not 1<=args.workers<=16:p.error("Invalid pair count or worker count")
    if not args.prepare and (args.seed is not None or args.pairs!=128 or args.workers!=4):p.error("The registered plan controls run settings")
    (campaign/"strength").mkdir(exist_ok=True)
    with FileLock(str(campaign/"strength/owner.lock"),timeout=0):
        if args.prepare:print(prepare(campaign,args.seed,args.pairs,args.workers))
        else:run(campaign,args.names_only)
