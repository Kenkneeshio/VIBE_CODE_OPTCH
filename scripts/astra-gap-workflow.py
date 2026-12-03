"""Fit replay preferences and gate a challenger against two frozen local policies."""
import argparse
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import uuid

from filelock import FileLock
from neural_publication import publish_bytes

FROZEN = {
    "r018": Path("data/training/r018-threeway-20261202/model.json"),
    "r392": Path("data/training/karoo-counterfactual-20261202/baseline.json.gz"),
}


def provenance(weights):
    paths = []
    for cohort in ("karoo-mirror-20261201-astra","karoo-mirror-20261201-deepseek","r018-threeway-20261202-astra"):
        folder = Path("data/training") / cohort
        paths.extend([folder/"schedule.json", folder/"results.json", *sorted(folder.glob("game-*.jsonl.gz"))])
    def decision_digest(path):
        digest=hashlib.sha256()
        if path.suffix==".gz":
            # Notes and refreshed shadow annotations do not change replay commands.
            with gzip.open(path,"rt",encoding="utf8") as stream:
                for line in stream:
                    row=json.loads(line)
                    digest.update(json.dumps([row["revision"],row["source"],row["command"]],
                                             sort_keys=True,separators=(",",":")).encode()+b"\n")
        else:
            digest.update(json.dumps(json.loads(path.read_bytes()),sort_keys=True,separators=(",",":")).encode())
        return digest.hexdigest()
    return {"baseSha256":hashlib.sha256(weights).hexdigest(),
            "decisionInputs":{p.as_posix():decision_digest(p) for p in paths}}


def save(path, data):
    if not publish_bytes(path, data):
        raise OSError(f"Could not publish {path}")


def assess(rows):
    leaders = {}
    for row in rows:
        group = leaders.setdefault(row["leader"], {})
        assert row["seed"] not in group
        runs = row["results"]
        mirror = row["leader"] == "OP18-001"
        versions = ["challenger"] if mirror else ["baseline", "challenger"]
        assert sorted((r["version"], r["seat"]) for r in runs) == sorted(
            (v, s) for v in versions for s in ("p1", "p2"))
        challenger = sum(r["win"] for r in runs if r["version"] == "challenger")
        baseline = 2-challenger if mirror else sum(r["win"] for r in runs if r["version"] == "baseline")
        group[row["seed"]] = (challenger, baseline)
    assert set(leaders) == {"OP18-001", "OP06-022", "OP11-041", "OP18-021"}
    summary = {}
    for leader, group in leaders.items():
        assert len(group) == (100 if leader == "OP18-001" else 12)
        wins, reference = map(sum, zip(*group.values()))
        plus = sum(a>b for a,b in group.values())
        minus = sum(a<b for a,b in group.values())
        n = plus+minus
        p = min(1, 2*sum(math.comb(n,i) for i in range(min(plus,minus)+1))/2**n)
        summary[leader] = dict(games=2*len(group), wins=wins, referenceWins=reference,
                               better=plus,worse=minus,tied=len(group)-n,pairedSignP=p)
    head = summary["OP18-001"]
    passed = head["wins"] > head["referenceWins"] and head["pairedSignP"] < .05 and all(
        r["wins"] >= r["referenceWins"] for r in summary.values())
    return dict(passed=passed, leaders=summary)


def run(root, source):
    root.mkdir(parents=True,exist_ok=True)
    env = dict(os.environ, OPAI_CF_WORK=str(root.resolve()), OPAI_ASTRA_REVIEW="1")
    raw=source.read_bytes()
    with FileLock(str(root/"workflow.lock"),timeout=0):
        frozen=root/"baseline.json"
        if frozen.exists() and frozen.read_bytes()!=raw:
            raise ValueError("Baseline differs; choose a new experiment directory")
        save(frozen,raw)
        inputs=root/"inputs.json"
        stamp=provenance(raw)
        if inputs.exists() and json.loads(inputs.read_bytes())!=stamp:
            raise ValueError("Replay corpus changed; choose a new experiment directory")
        save(inputs,json.dumps(stamp,indent=2).encode())
        if not (root/"review.json").exists():
            subprocess.run(["node","scripts/astra-disagreement.mjs"],env=env,check=True)
        review=json.loads((root/"review.json").read_bytes())
        if not any(r["cohort"].endswith("astra") and not r["held"] for r in review):
            result={"eligibleForPromotion":False,"reason":"No training-side Astra disagreements","newPaidCalls":0}
            save(root/"promotion.json",json.dumps(result).encode())
            return result
        if not (root/"fit.json").exists() or not (root/"challenger.json").exists():
            subprocess.run([sys.executable,"scripts/karoo-preference-fit.py"],env=env,check=True)
        fit=json.loads((root/"fit.json").read_bytes())
        if fit.get("skipped"):
            result={"eligibleForPromotion":False,"reason":fit["skipped"],"newPaidCalls":0}
            save(root/"promotion.json",json.dumps(result).encode())
            return result
        candidate=(root/"challenger.json").read_bytes()
        digest=lambda data: hashlib.sha256(data).hexdigest()
        manifest=root/"exam.json"
        if not manifest.exists():
            save(manifest,json.dumps(dict(seed="astra-gap-"+uuid.uuid4().hex, candidate=digest(candidate))).encode())
        exam=json.loads(manifest.read_bytes())
        assert exam["candidate"]==digest(candidate)
        result={"exam":exam,"frozen":{},"newPaidCalls":0}
        for label,file in FROZEN.items():
            dest=root/label
            dest.mkdir(exist_ok=True)
            weights=file.read_bytes()
            if file.suffix==".gz":weights=gzip.decompress(weights)
            if (dest/"baseline.json").exists() and (dest/"baseline.json").read_bytes()!=weights:
                raise ValueError("Frozen opponent changed")
            save(dest/"baseline.json",weights)
            save(dest/"challenger.json",candidate)
            if not (dest/"arena.json").exists():
                subprocess.run(["node","scripts/karoo-counterfactual.mjs","arena"],env=dict(env,
                               OPAI_CF_WORK=str(dest.resolve()),OPAI_CF_EXAM_SEED=exam["seed"]),check=True)
            result["frozen"][label]={**assess(json.loads((dest/"arena.json").read_bytes())), "sha256":digest(weights)}
        result["eligibleForPromotion"]=all(r["passed"] for r in result["frozen"].values())
        save(root/"promotion.json",json.dumps(result,indent=2).encode())
        print(json.dumps(result),flush=True)
        return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work",type=Path,required=True)
    parser.add_argument("--model",type=Path,default=FROZEN["r018"])
    args=parser.parse_args()
    run(args.work,args.model)
