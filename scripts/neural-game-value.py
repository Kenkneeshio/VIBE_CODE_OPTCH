"""Learn a cross-format public-board value estimate from completed simulator games."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import random
import time
import uuid

import numpy as np
import torch
from torch import nn


def read_game(path):
    with gzip.open(path,"rt",encoding="utf8") as f:
        game=json.load(f)
    if game["encoder"]!="opai-board-value-v1" or not game["rows"]:
        raise ValueError("Empty or incompatible training capture")
    x=np.asarray([r["features"] for r in game["rows"]],dtype=np.float32)
    if x.ndim!=2 or x.shape[1]!=47 or not np.isfinite(x).all():
        raise ValueError("Invalid public board features")
    winner=game["winner"]
    labels=[]
    for r in game["rows"]:
        seat=r["seat"]
        if winner=="Draw":
            labels.append(.5)
        elif winner in ("p1","p2") and seat in ("p1","p2"):
            labels.append(float(winner==seat))
        elif winner in ("Team A","Team B") and seat in ("A1","B1","A2","B2"):
            labels.append(float(winner[-1]==seat[0]))
        else:
            raise ValueError("Invalid game outcome")
    return game["group"],x,np.array(labels,dtype=np.float32)


def train(root,epochs=8,device=None):
    corpus=root/"training"/"live-games"
    files=sorted((corpus/"matches").glob("*.json.gz"))
    manifest=hashlib.sha256(Path(__file__).read_bytes())
    manifest.update(str(epochs).encode())
    for p in files:
        manifest.update(hashlib.sha256(p.read_bytes()).digest())
    run=corpus/"value-history"/manifest.hexdigest()
    report=run/"metrics.json"
    if report.exists():
        return {**json.loads(report.read_bytes()),"cached":True}
    splits=[[],[]]
    groups=[set(),set()]
    for p in files:
        key,_,_=read_game(p)
        # A stable assignment also covers multiple controllers replaying the same deal.
        k=int(int(key[:8],16)%5==0)
        groups[k].add(key)
        splits[k].append(p)
    if not all(splits):
        return {"status":"waiting-for-independent-deals","games":len(files),"trainGroups":len(groups[0]),"validationGroups":len(groups[1])}
    assert not groups[0].intersection(groups[1])
    device=device or ("cuda" if torch.cuda.is_available() else "cpu")
    torch.set_num_threads(1)
    torch.manual_seed(620)
    model=nn.Sequential(nn.Linear(47,64),nn.ReLU(),nn.Linear(64,32),nn.ReLU(),nn.Linear(32,1)).to(device)
    optimizer=torch.optim.AdamW(model.parameters(),lr=.001)
    pacer=None
    if device=="cuda" and os.environ.get("OPAI_RESOURCE_CONTROL"):
        from neural_resources import CudaPacer
        pacer=CudaPacer()
    def evaluate():
        losses=[]
        with torch.inference_mode():
            for p in splits[1]:
                _,x,y=read_game(p)
                probs=model(torch.from_numpy(x).to(device)).flatten().sigmoid().cpu().numpy()
                losses.append(float(((probs-y)**2).mean()))
        return float(np.mean(losses))
    rng=random.Random(620)
    initial=evaluate()
    # Report the final predeclared epoch on a disjoint set; never select by game outcome here.
    for _ in range(epochs):
        order=splits[0].copy()
        rng.shuffle(order)
        for p in order:
            start=time.perf_counter()
            _,x,y=read_game(p)
            logits=model(torch.from_numpy(x).to(device)).flatten()
            loss=nn.functional.binary_cross_entropy_with_logits(logits,torch.from_numpy(y).to(device))
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            if pacer:
                pacer.finish(start,torch.cuda.synchronize)
    score=evaluate()
    run.mkdir(parents=True,exist_ok=True)
    result={"status":"trained","objective":"public-board terminal win probability for acting seat",
            "encoder":"opai-board-value-v1","games":len(files),"trainGames":len(splits[0]),"validationGames":len(splits[1]),
            "trainGroups":len(groups[0]),"validationGroups":len(groups[1]),"datasetVersion":run.name,
            "epochs":epochs,"device":device,"initialValidationBrier":initial,"validationBrier":score,"paidCalls":0}
    def save(path,obj):
        tmp=run/(path.name+"."+uuid.uuid4().hex+".tmp")
        tmp.write_text(json.dumps(obj,allow_nan=False),encoding="utf8")
        tmp.replace(path)
    save(run/"model.json",{"encoder":result["encoder"],"objective":result["objective"],"datasetVersion":run.name,
                           "corpusGroups":sorted(groups[0]|groups[1]),
                           "layers":[{"weight":m.weight.tolist(),"bias":m.bias.tolist()} for m in model if isinstance(m,nn.Linear)]})
    save(report,result)
    return result


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root",type=Path,default=Path(os.getenv("GAME_DATA_DIR","runtime")))
    p.add_argument("--epochs",type=int,default=8)
    p.add_argument("--device",choices=("cpu","cuda"))
    p.add_argument("--report",type=Path,help="Save this run's result for the training supervisor")
    a=p.parse_args()
    if not 1<=a.epochs<=100:
        p.error("Expected 1 to 100 epochs")
    report=json.dumps(train(a.root,a.epochs,a.device),allow_nan=False)
    if a.report:
        with a.report.open("x",encoding="utf8") as target:
            target.write(report)
    print(report)
