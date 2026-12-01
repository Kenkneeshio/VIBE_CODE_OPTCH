"""Use spare CPU and GPU capacity for the fixed engine reference evaluation."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

def main(root,pairs):
    control=root/"reference-control.json"
    def save(workers,share):
        obj=dict(workers=workers,gpuShare=share,inFlight=4,gpuDuty=100)
        tmp=control.with_suffix(".tmp");tmp.write_text(json.dumps(obj));tmp.replace(control)
    save(2,50)
    env={**os.environ,"OPAI_DECK_POOL":str(root/"decks.json"),"OPAI_EVAL_PYTHON":sys.executable,"OPAI_RESOURCE_CONTROL":str(control)}
    with (root/"reference-background.log").open("w") as log:
        proc=subprocess.Popen(["node","scripts/neural-evaluate.mjs",str(root/"start"),str(pairs),root.name+"-holdout","independent",str(min(12,os.cpu_count() or 1)),"adaptive","--prepare-reference"],env=env,stdout=log,stderr=log)
        try:
            while proc.poll() is None:
                if not (root/"hardware.jsonl").exists():
                    time.sleep(.5)
                    continue
                with (root/"hardware.jsonl").open("rb") as f:
                    f.seek(max(0,f.seek(0,2)-4096))
                    rows=[json.loads(l) for l in f.read().splitlines() if l.startswith(b'{"at"') and l.endswith(b"}")]
                if rows:
                    h=rows[-1]
                    workers=max(1,min(12,round((95-h["cpu"])/6)+2))
                    share=min(100,max(0,(95-(h["gpu"] or 0))*2))
                    save(workers,share)
                time.sleep(1.5)
        finally:
            if proc.poll() is None:proc.terminate();proc.wait()
        if proc.returncode:raise SystemExit(proc.returncode)
if __name__=="__main__":main(Path(sys.argv[1]).resolve(),int(sys.argv[2]))
