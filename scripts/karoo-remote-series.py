"""Resume the two authorized Karoo series from their journals after transient provider errors."""
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psutil
from filelock import FileLock
from importlib.util import module_from_spec,spec_from_file_location

ROOT=Path(__file__).resolve().parents[1]
PREFIX="karoo-mirror-20261201-"
def active(series):
    for proc in psutil.process_iter(["cmdline"],ad_value=None):
        args=proc.info["cmdline"] or []
        if series in args and any(x.replace(chr(92),"/").endswith("scripts/random-rematch.mjs") for x in args):
            return True
    return False

def run(arm):
    series=PREFIX+arm
    cache=ROOT/".cache"/series
    result=ROOT/"data/training"/series/"results.json"
    retries=0
    with FileLock(str(cache/"supervisor.lock"),timeout=0):
        while not result.exists():
            if active(series):
                time.sleep(5)
                continue
            errors=cache/"errors.log"
            previous=errors.read_text(encoding="utf8",errors="replace") if errors.exists() else ""
            if previous:
                if not re.search("timed out|timeout|429|502|503|504|disconnected|not ready|rate.limit|temporarily unavailable|invalid model answer|unexpected token|JSON at position",previous,re.I) or retries>=5:
                    raise RuntimeError(arm+" requires attention; see "+str(errors))
                retries+=1
                errors.rename(cache/("attempt-"+str(time.time_ns())+".log"))
                time.sleep(min(retries*3,15))
            if arm=="deepseek":
                spec=spec_from_file_location("benchmark_service",ROOT/"scripts/openrouter-series.py")
                service=module_from_spec(spec);spec.loader.exec_module(service)
                service.ensure_session_worker()
            (cache/"running.lock").unlink(missing_ok=True)
            with errors.open("wb") as err,(cache/"match.log").open("ab") as out:
                subprocess.run(["node","scripts/random-rematch.mjs",series],cwd=ROOT,env={**os.environ,"OPAI_OPENROUTER_CONCURRENCY":"30"},
                    stderr=err,stdout=out,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        if arm=="deepseek":
            from neural_publication import publish_bytes
            receipt=cache/"provider-calls.jsonl"
            if receipt.exists() and not publish_bytes(result.parent/receipt.name,receipt.read_bytes()):
                raise OSError("Could not archive the provider receipt")
if __name__=="__main__":
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(run,["astra","deepseek"]))
