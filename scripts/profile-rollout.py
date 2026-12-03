"""Paired end-to-end CPU/CUDA branch benchmark with full decision parity checks."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import hashlib


def audit(path):
    h=hashlib.sha256()
    with path.open(encoding="utf8") as stream:
        for line in stream:
            row=json.loads(line)
            # Log probabilities can differ at floating point roundoff.
            h.update(json.dumps([row["group"],row["ply"],row["played"],row["outcome"],
                                 row.get("branch"),row.get("replay")],sort_keys=True).encode())
    return h.hexdigest()


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--work",type=Path,required=True)
    p.add_argument("--games",type=int,default=32)
    a=p.parse_args()
    a.work.mkdir(parents=True,exist_ok=True)
    results=[]
    for i,mode in enumerate(("cpu","cuda","cuda","cpu")):
        file=a.work/f"{i}-{mode}.jsonl"
        env=dict(os.environ,OPAI_COLLECT_DEVICE="adaptive",OPAI_GPU_BRANCHES=str(int(mode=="cuda")),
                 OPAI_EVAL_PYTHON=sys.executable)
        start=time.perf_counter()
        subprocess.run(["node","scripts/neural-rl-collect.mjs","data/neural/localopaimodelv0/model.json",
                        file,"r018-resource-test",str(a.games),"4",".8","--self-play"],env=env,check=True,
                       stdout=subprocess.DEVNULL)
        seconds=time.perf_counter()-start
        m=json.loads(Path(str(file)+".meta.json").read_bytes())
        digest=audit(file)
        if results and digest!=results[0]["actionDigest"]:
            raise ValueError("Actions, terminal outcomes or branch labels changed")
        results.append(dict(mode=mode,seconds=seconds,games=m["games"],decisions=m["decisions"],
                            decisionsPerSecond=m["decisions"]/seconds,actionDigest=digest,
                            gpu=m["gpuProfile"],workerMs=m["workerMs"]))
        (a.work/"profile.json").write_text(json.dumps(results,indent=2))
        print(mode,round(seconds,2),flush=True)
