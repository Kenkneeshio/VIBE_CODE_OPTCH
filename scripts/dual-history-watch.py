"""Supervise the requested local run and recover from a stalled worker or process exit."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import psutil
from filelock import FileLock


def stop_tree(child):
    try:
        parent=psutil.Process(child.pid)
        descendants=parent.children(recursive=True)
        parent.terminate()
        for process in descendants:
            try:process.terminate()
            except psutil.NoSuchProcess:pass
        psutil.wait_procs([parent,*descendants],timeout=5)
    except psutil.NoSuchProcess:pass


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--run-id",required=True)
    parser.add_argument("--storage",type=Path,default=Path("D:/OP-Sim-Game/training/dual-history"))
    args,rest=parser.parse_known_args()
    if not args.run_id.replace("-","").replace("_","").isalnum():parser.error("Invalid run ID")
    run=args.storage/"runs"/args.run_id
    run.mkdir(parents=True,exist_ok=True)
    trainer=Path(__file__).with_name("dual-history-training.py")
    command=[sys.executable,"-u",str(trainer),"--run-id",args.run_id,"--storage",str(args.storage),*rest]
    with FileLock(str(run/"watch.lock"),timeout=0),(run/"supervision.jsonl").open("a",buffering=1) as log:
        def note(event,**fields):
            log.write(json.dumps({"time":time.time(),"event":event,**fields})+"\n")
        failures=0
        while failures<4:
            if (run/"run.json").is_file():
                if time.time()>=json.loads((run/"run.json").read_bytes())["endsUnix"]:return
            child=subprocess.Popen(command)
            note("start",pid=child.pid,attempt=failures+1)
            previous={}; last={}
            while child.poll() is None:
                time.sleep(10)
                try:
                    s=json.loads((run/"status.json").read_bytes())
                except (FileNotFoundError,ValueError):continue
                now=time.time()
                if now>s["endsUnix"]+75:
                    note("deadline overrun",pid=child.pid);stop_tree(child);break
                if now>=s["endsUnix"]:continue
                problem=None
                for name,lane in s["lanes"].items():
                    progress=(lane["phase"],lane["epoch"],lane["games"],lane["arenaGames"],lane["decisions"])
                    if previous.get(name)!=progress:last[name]=now;previous[name]=progress
                    if lane["phase"]=="Error" or now-last[name]>300:
                        problem=name+" "+lane["phase"];break
                if problem:
                    note("recovery",lane=problem,pid=child.pid);stop_tree(child);break
            code=child.wait()
            note("exit",code=code)
            if code==0:
                state=json.loads((run/"status.json").read_bytes())
                if state.get("status")=="complete" and time.time()>=state["endsUnix"]:
                    final=Path(__file__).with_name("dual_history_final.py")
                    subprocess.run([sys.executable,str(final),str(run)],check=True)
                return
            failures+=1
            time.sleep(min(30,2**failures))
        raise SystemExit("Training supervisor exhausted its automatic recovery attempts")


if __name__=="__main__":main()
