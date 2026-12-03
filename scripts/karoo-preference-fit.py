"""Fit paired action preferences from local branch outcomes; select by whole-deal validation."""
import os
import copy
import hashlib
import json
import time
from collections import Counter
from pathlib import Path
import torch
from torch import nn

root=Path(os.getenv("OPAI_CF_WORK","runtime/training/karoo-counterfactual-20261202"))
raw=(root/"baseline.json").read_bytes()
base=json.loads(raw)
rows=json.loads((root/"review.json").read_bytes())
device="cuda" if torch.cuda.is_available() else "cpu"
torch.set_num_threads(1)
torch.manual_seed(20261202)
def save(name,value):
    (root/name).write_text(json.dumps(value,allow_nan=False),encoding="utf8")

for r in rows:
    r["localOnly"]=sum(a>b for a,b in r["pairs"])
    r["paidOnly"]=sum(b>a for a,b in r["pairs"])
    r["net"]=r["paidOnly"]-r["localOnly"]
    r["clear"]=abs(r["net"])>=3 and max(r["paidOnly"],r["localOnly"])>=.75*(r["paidOnly"]+r["localOnly"])
seeds=sorted({r["group"] for r in rows if not r["held"]},key=lambda s:hashlib.sha256(s.encode()).digest())
valid=set(seeds[:min(3,max(1,len(seeds)//4))]) if os.getenv("OPAI_ASTRA_REVIEW") else set(seeds[:3])
def split(r):
    return "audit" if r["held"] else "validation" if r["group"] in valid else "fit"
for r in rows:r["split"]=split(r)
assert len({r["group"] for r in rows if r["held"]}&set(seeds))==0
signals=Counter(r["category"] for r in rows if split(r)=="fit" and r["clear"] and r["net"]>0)
X=torch.tensor([r["features"] for r in rows],device=device)
X=((X-torch.tensor(base["mean"],device=device))/torch.tensor(base["scale"],device=device)).clamp(-8,8)
target=torch.tensor([r["net"]>0 for r in rows],device=device,dtype=torch.float32)
weight=torch.tensor([abs(r["net"])/12*(2 if r["clear"] else 1)*(1+signals[r["category"]]/max(1,sum(signals.values()))) for r in rows],device=device)
mask={k:torch.tensor([split(r)==k and (r["clear"] if k=="fit" and os.getenv("OPAI_ASTRA_REVIEW") else r["net"]!=0) for r in rows],device=device) for k in ("fit","validation","audit")}
if os.getenv("OPAI_ASTRA_REVIEW") and not all(m.any() for m in mask.values()):
    (root/"challenger.json").write_bytes(raw)
    save("fit.json",{"skipped":"Insufficient paired preferences in at least one deal split"})
    raise SystemExit(0)
assert all(m.any() for m in mask.values())
def net(wider):
    layers=[]
    previous=None
    for i,layer in enumerate(base["layers"]):
        w=torch.tensor(layer["weight"]);b=torch.tensor(layer["bias"])
        if previous is not None:
            w=w[:,previous]/previous.bincount()[previous]
        idx=torch.arange(len(b)*(3 if wider and i<2 else 2)//2)%len(b)
        lin=nn.Linear(w.shape[1],len(idx))
        with torch.no_grad():lin.weight.copy_(w[idx]);lin.bias.copy_(b[idx])
        layers.append(lin)
        if i<2:layers.append(nn.ReLU())
        previous=idx
    return nn.Sequential(*layers).to(device)
def margin(model):
    score=model(X).squeeze(-1)
    return score[:,1]-score[:,0]
def metrics(pred):
    return {k:{"positions":int(m.sum()),"accuracy":float(((pred[m]>0)==target[m]).float().mean()),
               "loss":float(torch.nn.functional.binary_cross_entropy_with_logits(pred[m],target[m]))} for k,m in mask.items()}
def train(wider):
    model=net(wider)
    with torch.no_grad():initial=margin(model).detach()
    assert torch.allclose(initial,reference,atol=.001,rtol=.001)
    opt=torch.optim.AdamW(model.parameters(),lr=.00008,weight_decay=.001)
    best=copy.deepcopy(model.state_dict());best_loss=float("inf");chosen=0
    m=mask["fit"];start=time.monotonic();step=0
    while time.monotonic()-start<4:
        pred=margin(model);bce=torch.nn.functional.binary_cross_entropy_with_logits(pred[m],target[m],reduction="none")
        loss=(weight[m]*bce).sum()/weight[m].sum()+.04*((pred[m]-initial[m])**2).mean()
        opt.zero_grad();loss.backward();opt.step();step+=1
        if step%5==0:
            with torch.no_grad():
                val=float(torch.nn.functional.binary_cross_entropy_with_logits(margin(model)[mask["validation"]],target[mask["validation"]]))
                if val<best_loss-1e-5:best_loss=val;chosen=step;best=copy.deepcopy(model.state_dict())
    model.load_state_dict(best)
    return model,{"width":"wider" if wider else "original","steps":step,"chosenStep":chosen,"secondsBudget":4,"metrics":metrics(margin(model).detach())}
with torch.no_grad():reference=margin(net(False)).detach()
results=[];model,result=train(False);results.append(result)
if result["metrics"]["validation"]["loss"]>=metrics(reference)["validation"]["loss"] or (result["metrics"]["fit"]["accuracy"]<.80 and result["metrics"]["validation"]["accuracy"]<.75):
    wide,trial=train(True);results.append(trial)
    if trial["metrics"]["validation"]["loss"]<result["metrics"]["validation"]["loss"]-.01:model,result=wide,trial
trained={**base,"layers":[{"weight":l.weight.detach().cpu().tolist(),"bias":l.bias.detach().cpu().tolist()} for l in model if isinstance(l,nn.Linear)]}
if result["chosenStep"]:save("challenger.json",trained)
else:(root/"challenger.json").write_bytes(raw)
save("fit.json",{"baseline":metrics(reference),"trials":results,"selected":result["width"],"step":result["chosenStep"],
                 "parameters":sum(p.numel() for p in model.parameters()),"recurringMistakes":dict(signals),"validationDeals":sorted(valid)})
save("review-summary.json",[{k:v for k,v in r.items() if k!="features"} for r in rows])
print("Selected",result["width"],result["chosenStep"],"audit",result["metrics"]["audit"])
