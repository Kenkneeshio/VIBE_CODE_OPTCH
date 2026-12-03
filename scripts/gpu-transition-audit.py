"""Differential gate for the three CUDA rollout primitives on recorded legal games."""
import argparse
import json
from pathlib import Path
import subprocess
import torch


def transition(kind, state):
    a,b,c=state.unbind(dim=1)
    if kind=="attach":
        return torch.stack((a-c,b+c),dim=1)
    if kind=="attack":
        # An ordinary declaration rests the attacker and starts its battle.
        return torch.stack((torch.zeros_like(a),a),dim=1)
    if kind=="draw":
        return torch.stack((a-1,b+1,c),dim=1)
    raise ValueError(kind)


def audit():
    rows=json.loads(subprocess.check_output(["node","scripts/gpu-transition-fixtures.mjs"]))
    results={}
    for kind in ("attach","attack","draw"):
        cases=[r for r in rows if r["op"]==kind]
        if not cases:raise ValueError(f"No {kind} transitions")
        values=torch.tensor([r["input"] for r in cases],device="cuda",dtype=torch.int32)
        actual=transition(kind,values).cpu().tolist()
        failures=[{"game":r["game"],"revision":r["revision"],"expected":r["expected"],"actual":got}
                  for r,got in zip(cases,actual) if r["expected"]!=got]
        results[kind]={"checked":len(cases),"differences":failures}
    return {"device":torch.cuda.get_device_name(),"operations":results,
            "scope":"Resource counts, attacker state and identity of ordinary turn draws",
            "trainingSource":"authoritative CPU simulator"}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    report=audit()
    if args.output:args.output.write_text(json.dumps(report,indent=2))
    print(json.dumps(report))
    if any(result["differences"] for result in report["operations"].values()):
        raise SystemExit("CUDA primitives require effect handling before use in rollouts")
