"""Distill archived legal choices on CUDA. Select the update using leave-one-game-out loss."""
import argparse
import gzip
import hashlib
import json
import time
import runpy
from pathlib import Path

import numpy as np
import torch
from torch import nn


pacer=runpy.run_path(str(Path(__file__).with_name("neural_resources.py")))["CudaPacer"]()


def fit(source, capture, output, epochs, gpu_target):
    raw = gzip.decompress(source.read_bytes()) if source.suffix==".gz" else source.read_bytes()
    model = json.loads(raw)
    data = json.loads(capture.read_bytes())
    if data["encoderVersion"] != model["encoderVersion"]:
        raise ValueError("Teacher encoder mismatch")
    torch.set_num_threads(1)
    torch.cuda.set_device(0)
    rows = data["rows"]
    groups = sorted({r["group"] for r in rows})
    if len(groups) < 4:
        raise ValueError("At least four complete games required")
    # Each fold has its own weights. The last model sees all games for export.
    device = "cuda"
    n = min(10,len(groups))
    group = torch.tensor([groups.index(r["group"]) for r in rows], device=device)
    by_game = 1. / torch.bincount(group)[group]
    lengths = np.array([len(r["features"]) for r in rows])
    flat = np.concatenate([r["features"] for r in rows]).astype(np.float32)
    x = torch.tensor(np.clip((flat-np.float32(model["mean"]))/np.float32(model["scale"]),-8,8), device=device)
    local = np.arange(max(lengths))
    mask = torch.tensor(local >= lengths[:, None], device=device)
    indices = torch.tensor(np.minimum(local, lengths[:,None]-1) + (lengths.cumsum()-lengths)[:,None], device=device)
    labels = torch.tensor([r["choice"] for r in rows], device=device)
    # Batch folds together when memory permits, without changing the optimization objective.
    free, _ = torch.cuda.mem_get_info()
    largest = max(len(layer["bias"]) for layer in model["layers"])
    per_fold = len(x) * largest * 4 * 10
    capacity = max(1, min(n+1, int(free * gpu_target / 100 / per_fold)))
    losses, correct, exported = [], [], []
    start=0
    while start<n+1:
        control=pacer.read()
        width=min(capacity, max(1,round(capacity*control.get("gpuDuty",100)/100)))
        if control.get("memoryPressure"):width=1
        folds = torch.arange(start,min(n+1,start+width),device=device)
        start+=len(folds)
        train = group.remainder(n) != folds[:,None]
        held = ~train
        params = nn.ParameterList()
        for layer in model["layers"]:
            for arr in (np.array(layer["weight"]).T, np.array(layer["bias"])[None,:]):
                params.append(nn.Parameter(torch.tensor(arr,device=device,dtype=torch.float32).repeat(len(folds),1,1)))
        optimizer = torch.optim.AdamW(params,lr=.00008,weight_decay=0.)
        weight = train.float() * by_game
        weight = weight / weight.sum(dim=1,keepdim=True)
        batch_losses, batch_correct = [], []
        for epoch in range(epochs+1):
            epoch_started=time.monotonic()
            h = x.expand(len(folds),-1,-1)
            for i in range(0,len(params),2):
                h = torch.baddbmm(params[i+1],h,params[i])
                if i+2 < len(params):
                    h = h.relu()
            logits = h.squeeze(-1)[:,indices].masked_fill(mask,-torch.inf)
            logp = logits.log_softmax(-1)
            nll = -logp.gather(-1,labels.expand(len(folds),-1).unsqueeze(-1)).squeeze(-1)
            with torch.no_grad():
                held_weights = held * by_game
                counts = held_weights.sum(dim=1).clamp_min(1e-6)
                batch_losses.append(((held_weights*nll).sum(dim=1)/counts).tolist())
                batch_correct.append(((held_weights*(logits.argmax(-1)==labels)).sum(dim=1)/counts).tolist())
                if folds[-1].item() == n:
                    exported.append([v[-1].detach().clone() for v in params])
            if epoch == epochs:
                break
            if epoch == 0:
                anchor = logp.detach().masked_fill(mask,0)
            # Cross-entropy teaches the logged action. KL limits drift on other legal moves.
            kl = (logp.exp()*(logp.masked_fill(mask,0)-anchor)).sum(-1)
            loss = ((nll+0.5*kl)*weight).sum()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            pacer.finish(epoch_started,torch.cuda.synchronize)
        losses.extend(np.array(batch_losses).T.tolist())
        correct.extend(np.array(batch_correct).T.tolist())
    fold_games = np.bincount(np.arange(len(groups)) % n)
    cv = np.average(losses[:n],axis=0,weights=fold_games)
    epoch = int(np.argmin(cv))
    teachers = sorted({name for entry in data["sources"] for name in (entry.get("controllers") or [entry.get("teacher","gpt-6.2-astra")])})
    result = {"teachers":teachers,"games":len(groups),"folds":n,"decisions":len(rows),"selectedEpoch":epoch,"meanHeldGameNll":cv.tolist(),
              "meanHeldGameAccuracy":np.average(correct[:n],axis=0,weights=fold_games).tolist(),"parallelFolds":capacity,
              "sourceSha256":hashlib.sha256(raw).hexdigest(),"sources":data["sources"],"paidCalls":0}
    output.mkdir(exist_ok=True,parents=True)
    selected = exported[epoch]
    layers = [{"weight":selected[i].T.tolist(),"bias":selected[i+1][0].tolist()} for i in range(0,len(selected),2)]
    (output/"model.json").write_bytes(json.dumps({**model,"layers":layers,
        "objective":"archived_astra_imitation" if teachers==["gpt-6.2-astra"] else "archived_teacher_imitation","teachers":teachers,"behaviorSha256":result["sourceSha256"]}).encode() if epoch else raw)
    (output/"teacher-metrics.json").write_text(json.dumps(result,indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("source","capture","output"):
        p.add_argument(name,type=Path)
    p.add_argument("--epochs",type=int,default=12)
    p.add_argument("--target",type=int,default=90)
    args=p.parse_args()
    if not 1 <= args.epochs <= 100 or not 1 <= args.target <= 95:
        p.error("Invalid training limits")
    fit(args.source,args.capture,args.output,args.epochs,args.target)
