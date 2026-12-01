"""Blend two independently trained, architecturally aligned neural checkpoints from one starting model."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np


def blend(left,right):
    for key in ("model","encoderVersion","mean","scale"):
        if left[key]!=right[key]:
            raise ValueError("Incompatible neural model inputs")
    if len(left["layers"])!=len(right["layers"]):raise ValueError("Different model depths")
    layers=[]
    for a,b in zip(left["layers"],right["layers"]):
        out={}
        for key in ("weight","bias"):
            x=np.asarray(a[key],dtype=np.float64)
            y=np.asarray(b[key],dtype=np.float64)
            if x.shape!=y.shape or not np.isfinite(x).all() or not np.isfinite(y).all():
                raise ValueError("Incompatible neural weights")
            out[key]=((x+y)*.5).tolist()
        layers.append(out)
    return {**{k:left[k] for k in ("model","encoderVersion","format","mean","scale")},
            "objective":"equal_parameter_average_from_common_start","layers":layers}


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("self_root",type=Path);p.add_argument("engine_root",type=Path);p.add_argument("output",type=Path)
    args=p.parse_args()
    models=[]
    hashes=[]
    src=None
    for lane,root in (("self",args.self_root),("engine",args.engine_root)):
        status=json.loads((root/"status.json").read_bytes())
        if status["phase"] not in ("evaluation","finished") or status["opponent"]!=lane:raise ValueError("Track not frozen")
        if src is not None and status["initialSha"]!=src:raise ValueError("Need a common starting checkpoint")
        src=status["initialSha"]
        raw=(root/status["best"]/"model.json").read_bytes()
        models.append(json.loads(raw));hashes.append(hashlib.sha256(raw).hexdigest())
    result=blend(*models)
    result.update(sourceCheckpoints=hashes,commonStart=src)
    args.output.parent.mkdir(exist_ok=True,parents=True)
    with args.output.open("x") as f:json.dump(result,f,separators=(",",":"),allow_nan=False)
