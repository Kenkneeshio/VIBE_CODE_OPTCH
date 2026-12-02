"""Publish a public progress board for every recorded local AI tournament."""
import json
from pathlib import Path
import sys
import time
from neural_publication import publish_bytes

def read(p):return json.loads(p.read_bytes())
def write(p,content):
    return publish_bytes(p,content)
def follow(root):
    book=read(root/"decks.json")["decks"];cards=read(Path("data/cards.json"))
    base=Path("public/training-tournaments")/root.name;base.mkdir(parents=True,exist_ok=True)
    done=set();versions={};rounds=[]
    while True:
        try:
            s=read(root/"status.json")
        except PermissionError as error:
            if getattr(error,"winerror",None) not in (5,32,33):raise
            time.sleep(.25)
            continue
        folders=sorted(root.glob("r[0-9][0-9][0-9]"))
        for folder in folders:
            if folder in done:continue
            manifest=folder/"games.jsonl.meta.json";field=folder/"tournament-field.json"
            if not field.exists() and not manifest.exists():continue
            complete=manifest.exists()
            if complete:
                m=read(manifest)
                if not m.get("tournaments"):done.add(folder);continue
                outcomes=m["results"]
            else:
                m=read(field);outcomes=[]
                for shard in folder.glob("tournament-results-*.jsonl"):
                    for line in shard.read_bytes().splitlines():
                        if line.endswith(b"}"):outcomes.append(json.loads(line))
            out={v["game"]:v["winner"] for v in outcomes}
            pods={}
            for g,(e,ds) in enumerate(zip(m["tournaments"],m["deckSchedule"])):
                pod=pods.setdefault(e["pod"],{})
                for i,slot in enumerate(e["seats"]):
                    code=book[ds[i]]["leader"]
                    entrant=pod.setdefault(slot,{"seat":slot,"leader":cards[code]["name"],"code":code,"games":[]})
                    enemy=book[ds[1-i]]["leader"]
                    won=None if g not in out else out[g]==("p2" if i else "p1")
                    entrant["games"].append({"stage":e["stage"],"meeting":e["meeting"],"opponent":cards[enemy]["name"],"won":won})
            result=[]
            for pod,entrants in sorted(pods.items()):
                name=f"{folder.name}-pod{pod}.json"
                src=folder/("pod-"+str(pod)+".json")
                if pod==0 and not src.exists():src=folder/"featured-match.json"
                if src.exists() and versions.get(src)!=src.stat().st_mtime_ns:
                    try:write(base/name,src.read_bytes());versions[src]=src.stat().st_mtime_ns
                    except PermissionError:pass
                rows=list(entrants.values())
                for e in rows:
                    e["wins"]=sum(g["won"] is True for g in e["games"]);e["losses"]=sum(g["won"] is False for g in e["games"])
                rows.sort(key=lambda x:(-x["wins"],x["losses"],x["seat"]))
                for e in rows:e["rank"]=1+sum(x["wins"]>e["wins"] for x in rows)
                result.append({"pod":pod+1,"entrants":rows,"replay":name if (base/name).exists() else None})
            write(base/(folder.name+".json"),json.dumps({"pods":result,"complete":complete,"finishedGames":len(out),"scheduledGames":len(m["tournaments"])}).encode())
            if folder.name not in rounds:rounds.append(folder.name)
            if complete:done.add(folder)
        write(Path("public/training-tournament-index.json"),json.dumps({"run":root.name,"rounds":rounds,"updated":time.time()}).encode())
        if s["phase"] in ("finished","failed") or time.time()>s["started"]+s.get("downtimeSeconds",0)+s["trainingSeconds"]+1800:break
        time.sleep(3)
if __name__=="__main__":follow(Path(sys.argv[1]))
