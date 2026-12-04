"""Benchmark isolated native and matched dual-format training epochs on the same hardware.

With the CUDA Python interpreter, run this file with --output EMPTY_DIR --stage
prepare, then capture, then compare (or use all). Prepare freezes HEAD and both
published format champions. Capture runs the baseline's native on-policy epoch.
Compare freezes the current working tree, runs counterbalanced taped epochs,
and a separate native candidate epoch. Every epoch gets an isolated registry.
Read report.json for end-to-end measurements and parity, and */result.json for
checkpoint lineage, component times and resource samples. No network services.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import zipfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
FORMATS=("duel","buddy")
PACK=Path("D:/OP-Sim-Game/training/dual-history")


def read(path):
    return json.loads(path.read_bytes())


def write(path,value):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value,indent=2,allow_nan=False),encoding="utf-8")
    tmp.replace(path)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(*parts):
    return subprocess.check_output(["git","-C",str(ROOT),*parts])


def prepare(a):
    out=a.output
    out.mkdir(parents=True,exist_ok=True)
    if any(out.iterdir()):raise ValueError("Prepare requires an empty output directory")
    commit=git("rev-parse",a.ref+"^{commit}").decode().strip()
    source=out/"baseline"
    with tempfile.TemporaryDirectory(dir=out) as temp:
        bundle=Path(temp)/"head.zip"
        git("archive","--format=zip","--output",str(bundle),commit)
        with zipfile.ZipFile(bundle) as files:files.extractall(source)
    # The ignored, generated rules bundle is shared byte-for-byte by both arms.
    # Check its hash against the previously audited manifest when available.
    manifest=a.pools.parent/"duel-small-gains-v1/minute-180/pin.json"
    expected=read(manifest).get("runtime",{}) if manifest.is_file() else {}
    bundles={}
    for name in re.findall(r'["\']\./(\.cache/catalog-engine-[\w-]+\.mjs)["\']',(source/"catalog-game.mjs").read_text("utf-8")):
        bundle=source/name;bundle.parent.mkdir(exist_ok=True);shutil.copyfile(ROOT/name,bundle)
        bundles[name]=sha(bundle)
        if name in expected and bundles[name]!=expected[name]:raise ValueError("Installed rules bundle differs from the certified game rules")
    if not bundles:raise ValueError("No pinned game-rules bundle found in the selected revision")
    frozen=out/"frozen"; frozen.mkdir()
    models={}
    for fmt in FORMATS:
        ptr=read(a.storage/"champions"/(fmt+".json"))
        model=frozen/(fmt+".pt")
        shutil.copyfile(ptr["path"],model)
        if sha(model)!=ptr["sha256"]:raise ValueError("Champion changed during freeze: "+fmt)
        pool=frozen/(fmt+"-pool.json.gz");shutil.copyfile(a.pools/(fmt+"-pool.json.gz"),pool)
        models[fmt]={"sha256":ptr["sha256"],"version":ptr["version"],"poolSHA256":sha(pool)}
    write(out/"config.json",{"baseline":commit,"models":models,"rulesBundles":bundles,"pods":a.pods,"workers":a.workers,
        "inFlight":a.in_flight,"pairs":a.pairs,"seed":a.seed,"modelVersion":a.model_version,
        "baselineEnv":environment(a.baseline_env)})


def environment(items):
    pairs={}
    for item in items:
        key,sep,value=item.partition("=")
        if not sep or not key.startswith("OPAI_HISTORY_") or not key.replace("_","").isalnum():
            raise ValueError("Expected OPAI_HISTORY_<setting>=value")
        pairs[key]=value
    return pairs


def freeze_candidate(out,cfg,settings):
    dest=out/"candidate";meta=out/"candidate.json"
    if meta.exists():
        if read(meta)["env"]!=settings:raise ValueError("Candidate environment differs from the pinned run")
        return
    shutil.copytree(out/"baseline",dest)
    # Copy all tracked changes versus the pinned revision, plus newly added
    # implementation files. Raw training artifacts, local credentials and cache
    # directories never enter either implementation snapshot.
    tracked=git("diff","--name-only","-z",cfg["baseline"],"--").decode().split("\0")
    added=git("ls-files","--others","--exclude-standard","-z").decode().split("\0")
    def relevant(name):
        return (name.endswith((".mjs",".cjs",".js",".py",".cpp",".cu",".h",".wasm")) or
                (name.startswith("data/") and not name.startswith("data/training/") and name.endswith((".json",".json.gz"))))
    hashes={}
    for name in sorted(set(filter(relevant,tracked+added))):
        src=ROOT/name; dst=dest/name
        if src.is_file():
            dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst);hashes[name]=sha(dst)
        else:
            dst.unlink(missing_ok=True);hashes[name]=None
    write(meta,{"base":cfg["baseline"],"overlays":hashes,"env":settings})


def trial(a,tag,source,taped):
    out=a.output
    target=out/tag
    if (target/"result.json").exists():return read(target/"result.json")
    target.mkdir(exist_ok=False)
    cfg=read(out/"config.json")
    env={k:v for k,v in os.environ.items() if not k.startswith("OPAI_HISTORY_")}
    env.update(cfg["baselineEnv"] if source=="baseline" else read(out/"candidate.json")["env"])
    cmd=[sys.executable,str(HERE/"dual_throughput_trial.py"),str(out),tag,source,"taped" if taped else "native"]
    print("Starting",tag,flush=True)
    with (target/"worker.log").open("wb") as log:
        subprocess.run(cmd,cwd=out/source,env=env,stdout=log,stderr=subprocess.STDOUT,check=True)
    result=read(target/"result.json")
    print(tag,round(result["epochWallSeconds"],2),"seconds,",result["games"],"games,",result["decisions"],"decisions",flush=True)
    return result


def parameter_fingerprints(path):
    """Hash tensor contents on CPU after all timed trials; serialization uses random archive names."""
    import torch
    def fingerprint(obj):
        h=hashlib.sha256()
        def update(value):
            if torch.is_tensor(value):
                data=value.detach().cpu().contiguous()
                h.update(repr((str(data.dtype),tuple(data.shape))).encode())
                h.update(data.reshape(-1).view(torch.uint8).numpy().tobytes())
            elif isinstance(value,dict):
                h.update(b"{")
                for key in sorted(value,key=repr):update(key);update(value[key])
                h.update(b"}")
            elif isinstance(value,(list,tuple)):
                h.update(b"[")
                for part in value:update(part)
                h.update(b"]")
            else:h.update(repr(value).encode()+b"\x00")
        update(obj);return h.hexdigest()
    loaded=torch.load(path,map_location="cpu",weights_only=True)
    return {"weights":fingerprint(loaded["weights"]),"optimizer":fingerprint(loaded["optimizer"])}


def report(out):
    reference=read(out/"baseline-native/result.json")
    trials=[read(f) for f in sorted(out.glob("*/result.json"))]
    taped=[t for t in trials if t["mode"]=="taped"]
    parity={}
    def probe_error(p,q,key):
        errors=[abs(x[key]-y[key]) for x,y in zip(p,q,strict=True)]
        return max(errors) if all(math.isfinite(e) for e in errors) else None

    for t in trials:
        comparisons={}
        for fmt in FORMATS:
            a,b=reference["lanes"][fmt],t["lanes"][fmt]
            p,q=a["probe"],b["probe"]
            if not p or len(p)!=len(q):raise ValueError("Incomplete inference probes")
            for x,y in zip(p,q,strict=True):
                if x["case"]!=y["case"]:raise ValueError("Mismatched policy probes")
            timed=b.get("timedGreedyParity") or {}
            decisions=sum(row["decisions"] for stage,row in a["stages"].items() if stage in ("arena","confirmation"))
            fit_keys=("trainGames","validationGames","trainDecisions","validationDecisions","passesCompleted","updates","examplesSeen")
            comparisons[fmt]=dict(schedule=a["scheduleHash"]==b["scheduleHash"],
                terminalTrace=a["traceHash"]==b["traceHash"],optimizerInput=a["trainingHash"]==b["trainingHash"],
                sameStages=a["stages"]==b["stages"],
                optimizerWork=all(k in a["optimizer"] and a["optimizer"][k]==b["optimizer"].get(k) for k in fit_keys),
                timedArenaChoices=timed.get("choices"),timedArenaDifferences=timed.get("different"),
                everyTimedArenaChoiceMatched=(decisions>0 and timed.get("choices")==decisions and timed.get("different")==0)
                    if t["mode"]=="taped" else None,
                greedyIndices=all(x["index"]==y["index"] for x,y in zip(p,q)),
                maxLogPError=probe_error(p,q,"logp"),maxValueError=probe_error(p,q,"value"))
        parity[t["tag"]]=comparisons
    def good(t):
        return all(all(row[k] for k in ("schedule","terminalTrace","optimizerInput","greedyIndices","sameStages",
                                        "optimizerWork","everyTimedArenaChoiceMatched"))
            and all(row[k] is not None and row[k]<2e-5 for k in ("maxLogPError","maxValueError"))
            for row in parity[t["tag"]].values())
    times={src:[t["epochWallSeconds"] for t in taped if t["source"]==src] for src in ("baseline","candidate")}
    rates={t["tag"]:{k:t[k] for k in ("mode","source","games","decisions","epochWallSeconds","startupSeconds",
        "gamesPerSecond","decisionsPerSecond","resources")} for t in trials}
    splits={}
    for t in taped:
        match=re.fullmatch(r"(baseline|candidate)-taped-([1-9][0-9]*)",t["tag"])
        if not match or match[1]!=t["source"]:raise ValueError("Inconsistent matched repetition or source")
        pair=splits.setdefault(int(match[2]),{})
        if t["source"] in pair:raise ValueError("Duplicate timed repetition")
        pair[t["source"]]=t
    matched_pairs=[]
    for i,ab in sorted(splits.items()):
        if len(ab)!=2:continue
        left,right=ab["baseline"],ab["candidate"]
        matched_pairs.append({"repetition":int(i),"order":"AB" if int(i)%2 else "BA",
            "baselineSeconds":left["epochWallSeconds"],"candidateSeconds":right["epochWallSeconds"],
            "wallSpeedup":left["epochWallSeconds"]/right["epochWallSeconds"]})
    paired=bool(splits and sorted(splits)==list(range(1,max(splits)+1)) and len(matched_pairs)==len(splits))
    result={"baselineCommit":read(out/"config.json")["baseline"],"trials":rates,"parity":parity,"matchedPairs":matched_pairs,
        "allRepetitionsPaired":paired,"matchedEpochSeconds":times}
    native={t["source"]:t for t in trials if t["mode"]=="native"}
    if len(native)==2:
        result["nativeThroughputRatios"]={k:native["candidate"][k]/native["baseline"][k] for k in ("gamesPerSecond","decisionsPerSecond")}
    optimizer_ok=False
    if all(t["lanes"][fmt].get("checkpoint") for t in trials for fmt in FORMATS):
        by_arm={}
        for t in trials:
            fingerprints=by_arm[t["tag"]]={}
            for fmt in FORMATS:
                ckpt=t["lanes"][fmt]["checkpoint"]
                if sha(Path(ckpt["path"]))!=ckpt["sha256"]:raise ValueError("Published trial checkpoint hash disagrees with artifact")
                fingerprints[fmt]=parameter_fingerprints(ckpt["path"])
        ref=by_arm["baseline-native"]
        result["matchedOptimizerParity"]={t["tag"]:{fmt:{k:by_arm[t["tag"]][fmt][k]==ref[fmt][k] for k in ("weights","optimizer")}
            for fmt in FORMATS} for t in taped}
        result["checkpointFingerprints"]=by_arm
        optimizer_ok=bool(taped and all(all(pair.values()) for lanes in result["matchedOptimizerParity"].values() for pair in lanes.values()))
    verified=paired and optimizer_ok and all(good(t) for t in taped)
    result.update(matchedTrialsValid=verified,matchedMedianSpeedup=(
        statistics.median(times["baseline"])/statistics.median(times["candidate"]) if verified else None))
    write(out/"report.json",result)
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--stage",choices=("prepare","capture","baseline-taped","compare","report","all"),default="all")
    p.add_argument("--ref",default="HEAD");p.add_argument("--storage",type=Path,default=PACK)
    p.add_argument("--pools",type=Path,default=PACK/"runs/history-20261203-dual-4h/pools")
    p.add_argument("--pods",type=int,default=4);p.add_argument("--workers",type=int,default=5)
    p.add_argument("--in-flight",type=int,default=12);p.add_argument("--pairs",type=int,default=12)
    p.add_argument("--seed",default="local-throughput-v1")
    p.add_argument("--model-version",default="Opai20261204v1.0")
    p.add_argument("--baseline-env",action="append",default=[]);p.add_argument("--candidate-env",action="append",default=[])
    p.add_argument("--repetitions",type=int,choices=range(1,6),default=2)
    a=p.parse_args();a.output=a.output.resolve()
    if not 1<=a.workers<=16 or not 1<=a.in_flight<=32 or not 1<=a.pods<=16 or not 2<=a.pairs<=128:
        p.error("Invalid worker, in-flight, pod or arena pair count")
    if not a.model_version.replace(".","").isalnum():p.error("Invalid model version")
    if a.stage in ("prepare","all"):prepare(a)
    if a.stage in ("capture","all"):trial(a,"baseline-native","baseline",False)
    if a.stage=="baseline-taped":
        if not (a.output/"tape.json").is_file():raise ValueError("Complete baseline capture first")
        trial(a,"baseline-taped-1","baseline",True)
    if a.stage in ("compare","all"):
        if not (a.output/"baseline-native/result.json").is_file():raise ValueError("Complete baseline capture first")
        freeze_candidate(a.output,read(a.output/"config.json"),environment(a.candidate_env))
        for i in range(a.repetitions):
            order=("baseline","candidate") if i%2==0 else ("candidate","baseline")
            for arm in order:trial(a,f"{arm}-taped-{i+1}",arm,True)
        trial(a,"candidate-native","candidate",False)
    if a.stage in ("report","compare","all"):
        result=report(a.output);print("Matched parity:",result["matchedTrialsValid"],"speedup:",result["matchedMedianSpeedup"])
        if a.stage!="report" and not result["matchedTrialsValid"]:raise SystemExit(2)


if __name__=="__main__":
    main()
