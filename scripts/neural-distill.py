"""Distill a fixed neural ensemble into one compact legal-action scorer."""
import argparse
import hashlib
import json
from pathlib import Path
import runpy

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

shared=runpy.run_path(str(Path(__file__).with_name("neural-train.py")))

def network(model,device):
    modules=[]
    for i,layer in enumerate(model["layers"]):
        m=nn.Linear(len(layer["weight"][0]),len(layer["bias"]))
        with torch.no_grad():
            m.weight.copy_(torch.tensor(layer["weight"]));m.bias.copy_(torch.tensor(layer["bias"]))
        modules.append(m)
        if i+1<len(model["layers"]):modules.append(nn.ReLU())
    return nn.Sequential(*modules).to(device)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ["teacher","init","run","output"]:p.add_argument("--"+name,type=Path,required=True)
    p.add_argument("--rounds",type=int,required=True)
    args=p.parse_args()
    report=json.loads((args.run/"status.json").read_bytes())
    if not 1<=args.rounds<=len(report["rounds"]):raise ValueError("Incomplete capture selection")
    init_raw=args.init.read_bytes();raw=args.teacher.read_bytes()
    teacher_ref=json.loads(raw); student_ref=json.loads(init_raw)
    if hashlib.sha256(init_raw).hexdigest() not in teacher_ref["memberSha256"]:raise ValueError("Expected a member of the fixed teacher")
    for key in ["model","encoderVersion","mean","scale"]:
        if student_ref[key]!=teacher_ref[key]:raise ValueError("Mismatch between teacher and initialization")
    data=[[],[]];groups=[set(),set()];sources=[]
    seed=620
    mean,scale=[np.array(teacher_ref[k],dtype=np.float32) for k in ["mean","scale"]]
    torch.manual_seed(seed);torch.set_num_threads(2)
    device="cuda" if torch.cuda.is_available() else "cpu"
    teacher=network(teacher_ref,device).requires_grad_(False); student=network(student_ref,device)
    for round_ in report["rounds"][:args.rounds]:
        folder=Path(round_["folder"])
        meta=json.loads((folder/'corrections.jsonl.meta.json').read_bytes()); digest=hashlib.sha256()
        if meta!=round_['metadata'] or meta['encoderVersion']!=teacher_ref['encoderVersion'] or meta['teacherSha']!=report['engineSha256']:raise ValueError("Capture provenance mismatch")
        with (folder/"corrections.jsonl").open("rb") as stream:
            for line in stream:
                digest.update(line); row=json.loads(line); group=row["group"]
                split=int(shared["teacher_validation_group"](group,seed));groups[split].add(group)
                if not group.startswith(meta["seed"]+"/"):raise ValueError("Invalid deal group")
                x=np.asarray(row["features"],dtype=np.float32)
                if x.ndim!=2 or x.shape[1]!=len(mean) or len(x)<2 or not np.isfinite(x).all():raise ValueError("Invalid features")
                x-=mean;x/=scale;np.clip(x,-8,8,out=x);data[split].append(x)
        trained=json.loads((folder/"metrics.json").read_bytes())
        if trained['seed']!=seed or digest.hexdigest()!=trained['dataset']['sha256']:raise ValueError("Unexpected teacher split or dataset")
        sources.append(digest.hexdigest())
    assert not groups[0].intersection(groups[1])
    # Exact menu widths avoid padding and ensure every probability belongs to a legal move.
    def make_batches(rows):
        indexed={}
        for x in rows:indexed.setdefault(len(x),[]).append(x)
        batches=[]
        with torch.no_grad():
            for width,items in sorted(indexed.items()):
                size=min(192,max(16,8192//width))
                for start in range(0,len(items),size):
                    x=torch.from_numpy(np.stack(items[start:start+size])).to(device)
                    target=teacher(x).squeeze(-1)
                    batches.append((x,target))
        return batches
    batches=[make_batches(split) for split in data]
    del data
    T=1.5;epochs=16
    def report_holdout():
        n=hits=0;kl=0.
        with torch.no_grad():
            for x,t in batches[1]:
                y=student(x).squeeze(-1);n+=len(t)
                hits+=(y.argmax(1)==t.argmax(1)).sum().item()
                kl+=F.kl_div(y.log_softmax(1),t.log_softmax(1),log_target=True,reduction="sum").item()
        return {"decisions":n,"top1Agreement":hits/n,"klNatsPerDecision":kl/n}
    before=report_holdout()
    opt=torch.optim.AdamW(student.parameters(),lr=.0004,weight_decay=.00005)
    rng=np.random.default_rng(seed)
    for epoch in range(epochs):
        for i in rng.permutation(len(batches[0])):
            x,t=batches[0][i];s=student(x).squeeze(-1)
            loss=F.kl_div((s/T).log_softmax(1),(t/T).log_softmax(1),reduction="batchmean",log_target=True)*(T*T)
            opt.zero_grad();loss.backward();nn.utils.clip_grad_norm_(student.parameters(),1.);opt.step()
    after=report_holdout()
    args.output.mkdir(parents=True,exist_ok=False)
    model={**student_ref,"objective":"masked_ensemble_distillation","temperature":T,"epoch":epochs,
        "teacherSha256":hashlib.sha256(raw).hexdigest(),"initializedFromSha256":hashlib.sha256(init_raw).hexdigest(),
        "datasetSha256":hashlib.sha256(json.dumps(sources).encode()).hexdigest(),"layers":[{"weight":m.weight.detach().cpu().tolist(),"bias":m.bias.detach().cpu().tolist()} for m in student[::2]]}
    shared["json_file"](args.output/"model.json",model)
    stats={"teacherSha256":model["teacherSha256"],"initializedFromSha256":model["initializedFromSha256"],"teacherParameterCount":sum(p.numel() for p in teacher.parameters()),
        "studentParameterCount":sum(p.numel() for p in student.parameters()),"teacherBytes":len(raw),"studentBytes":(args.output/"model.json").stat().st_size,"sources":sources,"trainGames":len(groups[0]),"validationGames":len(groups[1]),"trainingDecisions":sum(len(x) for x,_ in batches[0]),"epoch":epochs,"temperature":T,"initialHoldout":before,"finalHoldout":after}
    shared["json_file"](args.output/"distillation-report.json",stats); print(json.dumps(stats),flush=True)

if __name__=="__main__":
    main()
