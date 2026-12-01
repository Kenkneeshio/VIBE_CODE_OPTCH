"""Train a separate neural candidate from actions compared in matched simulation worlds."""
import argparse
import copy
import gzip
import hashlib
import itertools
import json
from pathlib import Path
import runpy

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

shared = runpy.run_path(str(Path(__file__).with_name("neural-train.py")))
read = lambda path: json.loads(path.read_bytes())
sha = lambda data: hashlib.sha256(data).hexdigest()

def model_bytes(directory):
    file = directory / "model.json"
    return file.read_bytes() if file.exists() else gzip.decompress((directory / "model.json.gz").read_bytes())

def read_pairs(run, report, limit, version, seed):
    pairs, anchors, groups, excluded, manifests = [], [], set(), set(), []
    rng = np.random.default_rng(seed)
    engine = sha(Path("data/local-action-policy.json").read_bytes())
    if engine != report["engineSha256"]:
        raise ValueError("Frozen engine changed")
    previous = run / "original"
    for item in report["rounds"][:limit]:
        folder = Path(item["folder"])
        meta = read(folder / "corrections.jsonl.meta.json")
        if (meta["studentSha"] != sha(model_bytes(previous)) or meta["teacherSha"] != engine
                or meta["encoderVersion"] != version or meta != item["metadata"]):
            raise ValueError(f"Dataset policy provenance mismatch in {folder}")
        previous = folder
        digest = hashlib.sha256()
        with (folder / "corrections.jsonl").open("rb") as stream:
            for line in stream:
                digest.update(line)
                row = json.loads(line)
                group = row["group"]
                if not group.startswith(meta["seed"] + "/"):
                    raise ValueError("Unexpected deal group")
                if shared["teacher_validation_group"](group, seed):
                    excluded.add(group)
                    continue
                groups.add(group)
                vectors = row["features"]
                # Sample ordinary, independent-of-result positions for reference-policy regularization.
                if rng.random() < .05:
                    alternative = int(rng.integers(len(vectors)))
                    anchors.append((vectors[row["played"]], vectors[alternative]))
                branch = row.get("branch") or {}
                if branch.get("method") != "matched-hidden-samples-terminal-rollout-v1":
                    continue
                comparisons = branch["comparisons"]
                for a, b in itertools.combinations(comparisons, 2):
                    left, right = a["outcomes"], b["outcomes"]
                    if len(left) != branch["samples"] or len(right) != len(left):
                        raise ValueError("Unmatched simulation worlds")
                    if None in left or None in right:
                        continue
                    if any(x not in (0,1) for x in left + right):
                        raise ValueError("Nonterminal label")
                    advantage = sum(left) - sum(right)
                    if not advantage:
                        continue
                    better, worse = (a,b) if advantage > 0 else (b,a)
                    if vectors[better["index"]] == vectors[worse["index"]]:
                        continue
                    weight = (abs(advantage)/len(left))**2
                    pairs.append((vectors[better["index"]], vectors[worse["index"]], weight))
        fingerprint = digest.hexdigest()
        train = read(folder / "metrics.json")
        if train["dataset"]["sha256"] != fingerprint or train["seed"] != seed:
            raise ValueError("Data or validation split changed")
        manifests.append({"seed":meta["seed"],"dataSha256":fingerprint,"teacherSha":engine,"studentSha":meta["studentSha"]})
    assert not groups.intersection(excluded)
    return pairs, anchors, {"trainingDeals":len(groups),"excludedValidationDeals":len(excluded),"sources":manifests}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",type=Path,required=True)
    parser.add_argument("--rounds",type=int,required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    report=read(args.run / "status.json")
    if not 1 <= args.rounds <= len(report["rounds"]):
        raise ValueError("Round incomplete")
    rounds=report["rounds"][:args.rounds]
    start=max(rounds,key=lambda item:(item["developmentWins"],item["round"]))
    raw=model_bytes(Path(start["folder"]))
    base=json.loads(raw)
    if base["model"]!="localopaimodelv0" or base["encoderVersion"]!="roger-public-v2":
        raise ValueError("Expected the public-v2 neural player")
    seed=base["seed"]; torch.manual_seed(seed); torch.set_num_threads(1)
    pairs, anchors, stats=read_pairs(args.run,report,args.rounds,base["encoderVersion"],seed)
    if len(pairs)<16 or not anchors:
        raise ValueError("Insufficient matched preference data")
    policy=nn.Sequential(nn.Linear(len(base["mean"]),96),nn.ReLU(),nn.Linear(96,48),nn.ReLU(),nn.Linear(48,1))
    with torch.no_grad():
        for module,layer in zip(policy[::2],base["layers"]):
            module.weight.copy_(torch.tensor(layer["weight"]));module.bias.copy_(torch.tensor(layer["bias"]))
    reference=copy.deepcopy(policy).requires_grad_(False)
    def tensor(rows):
        x=torch.tensor(np.array(rows,dtype=np.float32))
        return ((x-torch.tensor(base["mean"]))/torch.tensor(base["scale"])).clamp(-8,8)
    x,y,confidence=zip(*pairs)
    better,worse=tensor(x),tensor(y)
    w=torch.tensor(confidence,dtype=torch.float32)
    x,y=zip(*anchors); x,y=tensor(x),tensor(y)
    anchored=(reference(x)-reference(y)).squeeze(1)
    opt=torch.optim.AdamW(policy.parameters(),lr=.0005)
    epochs=[]
    for epoch in range(16):
        for i in torch.randperm(len(w)).split(64):
            gap=(policy(better[i])-policy(worse[i])).squeeze(1)
            # Optimize relative score changes, preserving the teacher's ordinary action margins.
            pref=(w[i]*F.softplus(-gap)).sum()/w[i].sum()
            k=torch.randint(len(x),(128,))
            stability=F.smooth_l1_loss((policy(x[k])-policy(y[k])).squeeze(1),anchored[k])
            opt.zero_grad();(pref+stability).backward()
            nn.utils.clip_grad_norm_(policy.parameters(),1.);opt.step()
        with torch.no_grad():
            gap=(policy(better)-policy(worse)).squeeze(1)
            epochs.append({"epoch":epoch+1,"weightedPairAgreement":float(((gap>0)*w).sum()/w.sum()),"meanAbsoluteAnchorShift":float(((policy(x)-policy(y)).squeeze(1)-anchored).abs().mean())})
    args.output.mkdir(parents=True,exist_ok=False)
    digest=sha(json.dumps(stats["sources"],sort_keys=True).encode())
    result={**base,"objective":"regularized_matched_terminal_preferences","initializedFromSha256":sha(raw),
            "datasetSha256":digest,"epoch":len(epochs),"layers":[{"weight":m.weight.detach().tolist(),"bias":m.bias.detach().tolist()} for m in policy[::2]]}
    shared["json_file"](args.output/"model.json",result)
    metrics={**stats,"anchorPositions":len(anchors),"pairs":len(w),"baseRound":start["round"],"baseDevelopmentWins":start["developmentWins"],"baseSha256":sha(raw),"epochs":epochs}
    shared["json_file"](args.output/"preference-metrics.json",metrics)
    print(json.dumps({k:v for k,v in metrics.items() if k not in ("sources","epochs")}),flush=True)

if __name__=="__main__":
    main()
