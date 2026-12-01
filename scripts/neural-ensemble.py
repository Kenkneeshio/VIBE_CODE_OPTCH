"""Fold equal-weight learned action scorers into one portable two-hidden-layer ReLU network."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np


def combine(models):
    first=models[0]
    if any(any(m[k]!=first[k] for k in ("model","encoderVersion","mean","scale")) for m in models):
        raise ValueError("Inputs and normalization must match")
    layers=[]
    for i in range(3):
        matrices=[np.array(m["layers"][i]["weight"]) for m in models]
        biases=[np.array(m["layers"][i]["bias"]) for m in models]
        if i==0:
            matrix=np.vstack(matrices)
            bias=np.concatenate(biases)
        elif i==1:
            matrix=np.zeros((sum(m.shape[0] for m in matrices),sum(m.shape[1] for m in matrices)))
            r=c=0
            for w in matrices:
                rows,cols=w.shape
                matrix[r:r+rows,c:c+cols]=w
                r+=rows
                c+=cols
            bias=np.concatenate(biases)
        else:
            matrix=np.hstack(matrices)/len(models)
            bias=np.mean(biases,axis=0)
        layers.append({"weight":matrix.tolist(),"bias":bias.tolist()})
    return {**{k:first[k] for k in ("model","format","encoderVersion","mean","scale")},
            "objective":"equal_weight_neural_ensemble","layers":layers}


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("output",type=Path)
    p.add_argument("inputs",nargs="+",type=Path)
    args=p.parse_args()
    raw=[path.read_bytes() for path in args.inputs]
    model=combine([json.loads(b) for b in raw])
    model["memberSha256"]=[hashlib.sha256(b).hexdigest() for b in raw]
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:
        json.dump(model,out,separators=(",",":"),allow_nan=False)
