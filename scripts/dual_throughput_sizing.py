"""Counterbalanced worker sizing on an existing complete dual-throughput benchmark.

Run with the CUDA Python interpreter and --output pointing to the benchmark.
Only one ongoing trial's verified replays occupy disk. Uses no live registry.
"""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys

HERE=Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_bytes())


def summarize(root,rows):
    reference=read(root/"baseline-native/result.json")
    groups={}
    for workers,trial in rows:
        for fmt in ("duel","buddy"):
            lane=trial["lanes"][fmt];base=reference["lanes"][fmt]
            if any(lane[k]!=base[k] for k in ("scheduleHash","trainingHash","traceHash")):
                raise ValueError("Sizing trial changed a schedule, complete replay or optimizer input")
            if (lane["stages"]!=base["stages"] or lane["timedGreedyParity"]["different"] or
                lane["timedGreedyParity"]["choices"]!=sum(r["decisions"] for s,r in base["stages"].items() if s!="selfplay")):
                raise ValueError("Scored decisions differ on the matched arena")
            probes=lane["probe"];target=base["probe"]
            if len(probes)!=len(target) or not target or any(
                a["case"]!=b["case"] or a["index"]!=b["index"] or any(abs(a[k]-b[k])>2e-5 for k in ("value","logp"))
                for a,b in zip(probes,target)):
                raise ValueError("Sizing trial changed fixed inference probes")
        groups.setdefault(workers,[]).append(trial)
    out={}
    for workers,group in groups.items():
        times=[r["epochWallSeconds"] for r in group]
        out[workers]={"trials":[r["tag"] for r in group],"seconds":times,"medianSeconds":statistics.median(times),
            "medianDecisionsPerSecond":statistics.median(r["decisionsPerSecond"] for r in group),
            "meanCpuPercent":statistics.mean(r["resources"]["cpuPercent"]["mean"] for r in group),
            "meanGpuPercent":statistics.mean(r["resources"]["gpuPercent"]["mean"] for r in group),
            "minAvailableRamGiB":min(r["resources"]["ramAvailableGiB"]["min"] for r in group),
            "peakVramMiB":max(r["resources"]["vramMiB"]["peak"] for r in group)}
    return out


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--workers",type=int,nargs="+",default=[3,5,6])
    args=p.parse_args();root=args.output.resolve()
    if len(args.workers)!=len(set(args.workers)) or not all(1<=w<=16 for w in args.workers):
        p.error("Specify distinct worker counts between 1 and 16")
    if not read(root/"report.json")["matchedTrialsValid"]:raise ValueError("A validated matched epoch benchmark is required")
    size=root/"sizing";size.mkdir(exist_ok=True)
    env={k:v for k,v in os.environ.items() if not k.startswith("OPAI_HISTORY_")}
    env.update(read(root/"candidate.json")["env"])
    rows=[]
    for rep,order in enumerate((args.workers,reversed(args.workers)),1):
        for w in order:
            tag=f"sizing/pass{rep}-{w}workers";folder=root/tag
            if not (folder/"result.json").exists():
                folder.mkdir(exist_ok=False)
                print("Starting",tag,flush=True)
                with (folder/"worker.log").open("wb") as f:
                    subprocess.run([sys.executable,str(HERE/"dual_throughput_trial.py"),str(root),tag,"candidate","taped",str(w)],
                        cwd=root/"candidate",env=env,check=True,stdout=f,stderr=subprocess.STDOUT)
            row=read(folder/"result.json");rows.append((w,row))
            summary=summarize(root,rows)
            result={"verified":True,"inFlightPerWorker":read(root/"config.json")["inFlight"],"workersPerLane":summary,
                "complete":len(rows)==2*len(args.workers)}
            tmp=size/"report.tmp";tmp.write_text(json.dumps(result,indent=2));tmp.replace(size/"report.json")
            print(tag,round(row["epochWallSeconds"],2),"seconds; all traces and training rows matched",flush=True)


if __name__=="__main__":
    main()
