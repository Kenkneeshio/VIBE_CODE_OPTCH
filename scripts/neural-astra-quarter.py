"""Run one journaled Astra Medium mirror at each authorized quarter-hour of a training run."""
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time

import psutil
from neural_publication import publish_bytes


def read(path):
    return json.loads(path.read_bytes())


def save(path, value):
    if not publish_bytes(path, (json.dumps(value, indent=2)+"\n").encode()):
        raise OSError(f"Could not publish {path}")


def live_worker(series):
    for proc in psutil.process_iter(["name", "cmdline"]):
        argv=proc.info["cmdline"] or []
        if (proc.info["name"] or "").lower() in ("node", "node.exe") and series in argv and any(
                item.replace("\\","/").endswith("scripts/random-rematch.mjs") for item in argv):
            return True
    return False


def prepare(root, series, slot, deck, due):
    target=Path("data/training")/series
    cache=Path(".cache")/series
    cache.mkdir(parents=True,exist_ok=True)
    target.mkdir(exist_ok=True)
    schedule=target/"schedule.json"
    if schedule.exists():return
    status=read(root/"status.json")
    checkpoint=status.get("best") or "start"
    raw=(root/checkpoint/"model.json").read_bytes()
    model=target/"model.json"
    save_path=model.with_suffix(".json.gz")
    save_path.write_bytes(gzip.compress(raw,mtime=0))
    leader=deck["leader"]
    cached=Path(".cache/catalog-astra-medium-three/matchup-plans.json")
    if cached.exists() and leader in (plans:=read(cached)):
        save(cache/"matchup-plans.json",{leader:plans[leader]})
    save(schedule,{"gameCount":1,"model":"gpt-6.2-astra","reasoning":"medium","version":"localopaimodelv0",
        "neuralCheckpoint":model.as_posix(),"policySha256":hashlib.sha256(raw).hexdigest(),"first":"p1",
        "optionsVersion":4,"identicalOrder":True,"trainingRun":root.name,"checkpointRound":checkpoint,
        "scheduledSlot":slot,"scheduledUtc":datetime.fromtimestamp(due,timezone.utc).isoformat(),
        "startedUtc":datetime.now(timezone.utc).isoformat(),"decks":[deck],
        "games":[{"seed":series.rsplit("-",1)[0]+"/"+f"{slot:02}","leader":leader,"astraSeat":"p2" if slot%2 else "p1"}]})


def launch(series, cache, attempts):
    # Never relaunch an active game. A stopped worker resumes at its last committed revision.
    if live_worker(series):return
    (cache/"running.lock").unlink(missing_ok=True)
    with (cache/"match.log").open("ab") as out,(cache/"errors.log").open("ab") as err:
        proc=subprocess.Popen(["node","scripts/random-rematch.mjs",series],stdout=out,stderr=err,
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    save(cache/"worker-state.json",{"pid":proc.pid,"attempts":attempts,"launched":time.time()})


def observe(root, tag, slot, start, decks, training):
    series=f"{tag}-{slot:02}"
    target=Path("data/training")/series
    cache=Path(".cache")/series
    due=start+(slot-1)*900
    row={"slot":slot,"due":due}
    if not (target/"schedule.json").exists():
        if time.time()<due:return {**row,"state":"scheduled"}
        if time.time()-due>90 or training["phase"]=="finished" or "trainingStopped" in training:
            return {**row,"state":"skipped"}
        prepare(root,series,slot,decks[(slot-1)%len(decks)],due)
    spec=read(target/"schedule.json")
    row.update(checkpoint=spec["checkpointRound"],sha=spec["policySha256"],deck=spec["decks"][0]["name"])
    result=target/"results.json"
    if result.exists():
        g=read(result)["games"][0]
        return {**row,"state":"verified",**{k:g[k] for k in ("first","winner","turn","actions","astraChoices","final")}}
    progress=read(cache/"status.json")[0] if (cache/"status.json").exists() else {}
    if progress.get("winner"):
        with (cache/"verify.log").open("w") as log:
            subprocess.run(["node","scripts/verify-neural-astra.mjs",series,"--capture"],stdout=log,stderr=log,check=True)
        return observe(root,tag,slot,start,decks,training)
    if live_worker(series):
        return {**row,"state":"playing","turn":progress.get("turn"),"revision":progress.get("revision")}
    state=read(cache/"worker-state.json") if (cache/"worker-state.json").exists() else {}
    attempts=state.get("attempts",int((cache/"worker.pid").exists()))
    last_launch=state.get("launched",0)
    if attempts and (cache/"errors.log").exists():
        error=(cache/"errors.log").read_bytes()[-5000:].decode(errors="replace").lower()
        if any(word in error for word in ("quota","usage limit","rate limit","unauthorized","authentication","rerouted","different model")):
            return {**row,"state":"failed","reason":"Astra access or quota error"}
    if attempts>=3:return {**row,"state":"failed","reason":"Three interrupted attempts; journal retained"}
    if time.time()-last_launch>30:launch(series,cache,attempts+1)
    return {**row,"state":"starting"}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run",type=Path)
    parser.add_argument("series")
    parser.add_argument("--start",required=True,help="ISO 8601 timestamp with offset")
    parser.add_argument("--slots",required=True,type=int)
    a=parser.parse_args()
    if not re.fullmatch(r"[a-z0-9-]+",a.series) or not 1<=a.slots<=24:parser.error("Invalid series or slot count")
    stamp=datetime.fromisoformat(a.start)
    if stamp.tzinfo is None:parser.error("Start timestamp must contain a UTC offset")
    start=stamp.timestamp()
    decks=read(Path("data/training/catalog-astra-medium-three/schedule.json"))["decks"]
    destination=a.run/"astra-checks.json"
    # One OS-owned lock for this campaign, released automatically even on process death.
    from filelock import FileLock
    with FileLock(str(a.run/"astra-checks.lock"),timeout=0):
        while True:
            training=read(a.run/"status.json")
            rows=[observe(a.run,a.series,i,start,decks,training) for i in range(1,a.slots+1)]
            output={"run":a.run.name,"series":a.series,"authorizedSlots":a.slots,"intervalMinutes":15,"games":rows}
            save(destination,output)
            if all(r["state"] in ("verified","failed","skipped") for r in rows):break
            time.sleep(3)


if __name__=="__main__":
    main()
