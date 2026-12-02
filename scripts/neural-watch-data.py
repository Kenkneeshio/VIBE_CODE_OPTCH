"""Publish only anonymous metrics and public-board playback for the training viewer."""
import json
from pathlib import Path
import sys
import time
import subprocess
import psutil
from neural_resources import targets
from neural_monitor_info import RunInspector
from neural_publication import publish_bytes

def read(p):return json.loads(p.read_bytes())
def publish(name,obj):
    publish_bytes(Path("public")/(name+".json"),json.dumps(obj,separators=(",",":")).encode())

def follow(root):
    cache={}
    last_frame=None
    latest_pods=[]
    pool=read(root/"decks.json")["decks"]
    cards=read(Path("data/cards.json"))
    inspector=RunInspector(root,cards)
    tournament_games=0
    scheduled_cards=set()
    while True:
        s=read(root/"status.json")
        board=root/s["folder"]/"featured-match.json" if s.get("folder") and s["phase"]!="finished" else None
        if not board or not board.exists():
            board=next((p for p in sorted(root.glob("r*/featured-match.json"),reverse=True)),None)
        if board and board.exists():
            key=(board,board.stat().st_mtime_ns)
            if key!=last_frame:
                publish("training-featured",read(board));last_frame=key
        if not (root/"hardware.jsonl").exists():
            time.sleep(.5)
            continue
        with (root/"hardware.jsonl").open("rb") as f:
            f.seek(max(0,f.seek(0,2)-131072))
            lines=f.read().splitlines()
        recent=[json.loads(line) for line in lines if line.startswith(b'{"at"') and line.endswith(b"}")]
        hw=recent[-1] if recent else {}
        window=[x for x in recent if x["at"]>=hw["at"]-60 and x["gpu"] is not None]
        gpu={"average":round(sum(x["gpu"]*x["seconds"] for x in window)/sum(x["seconds"] for x in window),1),"peak":max(x["gpu"] for x in window),"history":[x["gpu"] for x in window]} if window else {}
        device={}
        if "gpuClockMHz" in hw:
            device={k:hw[k] for k in ("gpuClockMHz","memoryClockMHz","vramTotalMiB","memoryBusyPercent")}
        else:
            try:
                fields=subprocess.check_output(["nvidia-smi","-i","0","--query-gpu=clocks.current.sm,clocks.current.memory,memory.total,utilization.memory","--format=csv,noheader,nounits"],text=True,timeout=3).strip().split(",")
                device=dict(zip(("gpuClockMHz","memoryClockMHz","vramTotalMiB","memoryBusyPercent"),map(int,fields)))
            except (OSError,subprocess.SubprocessError,ValueError):pass
        total=psutil.virtual_memory().total/2**20
        device.update(ramTotalMiB=total,ramUsedMiB=total-hw.get("ramAvailableMiB",total))
        if window:
            for metric in ("cpu","ram","vramMiB"):device[metric+"Mean"]=sum(x[metric]*x["seconds"] for x in window)/sum(x["seconds"] for x in window)
        rounds=[]
        for r in s["rounds"]:
            i=r["round"]
            if i not in cache:
                m=read(root/("r%03d"%i)/"ppo-metrics.json")
                meta=m["collection"]
                for seat in {seat for pair in meta.get("deckSchedule",[]) for seat in pair}:
                    deck=pool[seat]
                    scheduled_cards.add(deck["leader"])
                    scheduled_cards.update(deck["cards"])
                if meta.get("tournaments"):
                    tournament_games+=meta["games"]
                    latest_pods=[{"pod":p["pod"]+1,"round":i,"rows":[{**e,"leader":cards[pool[e["deck"]]["leader"]]["name"]} for e in p["entrants"]]} for p in meta.get("standings",[])]
                epoch=m["bestEpoch"]
                v=m["epochs"][epoch-1]["validation"] if epoch else m["initial"]
                cache[i]=dict(gain=m["initial"]["loss"]-v["loss"],kl=v["kl"],epochs=len(m["epochs"]),gpuMenus=meta.get("gpuMenus",0),cpuMenus=meta.get("cpuMenus",0),split=m.get("valueBaseline",{}).get("tournamentSplit",{}),
                              trainDeals=m["trainDeals"],validationDeals=m["validationDeals"],guard=m.get("guard",{}))
            rounds.append({**r,**cache[i]})
        checks=root/"astra-checks.json"
        s["cardCoverage"]={"catalog":len(cards),"inCompletedDecks":len(scheduled_cards)}
        publish("training-watch-data",{**s,**inspector.inspect(s),"astraChecks":read(checks) if checks.exists() else None,"rounds":rounds,"updated":time.time(),"gpuWindow":gpu,"device":device,"sample":{k:hw.get(k) for k in ("cpu","gpu","ram","control","at","vramMiB","gpuWatts")},"targets":hw.get("targets",targets()),"pods":latest_pods,"tournamentGames":tournament_games,"featuredVersion":last_frame[1] if last_frame else None})
        if s["phase"] in ("finished","failed"):break
        if time.time()>s["started"]+s.get("downtimeSeconds",0)+s["trainingSeconds"]+1800:break
        time.sleep(1.5)
if __name__=="__main__":follow(Path(sys.argv[1]))
