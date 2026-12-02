"""Compact training-room evidence from completed captures and local checkpoints."""
from collections import defaultdict
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import time

CATEGORIES = ("leaders","cards","combos")
def read(path):
    return json.loads(path.read_bytes())

class RunInspector:
    def __init__(self,root,cards):
        self.root = root
        self.cards = cards
        self.seen = set()
        self.counts = {kind:defaultdict(lambda:[0,0]) for kind in CATEGORIES}
        self.games = 0
        self.rankings = None
        self.specs = {}
        self.disk_time = -100
        self.disk = {}
        legacy = read(Path("data/training/astra-mirror-results.json"))
        self.historical = {"wins":legacy["localWins"],"games":legacy["paidGames"],
                           "opponent":legacy["model"],"effort":legacy["reasoning"]}
        self.released = self.model(Path("data/neural/localopaimodelv0/model.json.gz"))

    def model(self,path):
        if path not in self.specs:
            raw = path.read_bytes()
            weights = gzip.decompress(raw) if path.suffix==".gz" else raw
            model = json.loads(weights)
            widths = [len(model["mean"]),*[len(layer["bias"]) for layer in model["layers"]]]
            self.specs[path] = {"name":model["model"],"encoder":model["encoderVersion"],"widths":widths,
                "parameters":sum((a+1)*b for a,b in zip(widths,widths[1:])),
                "sha":hashlib.sha256(weights).hexdigest(),"fileBytes":len(raw),"path":str(path.relative_to(Path.cwd()) if path.is_relative_to(Path.cwd()) else path)}
        return self.specs[path]

    def leaderboard(self,rounds):
        changed = False
        for row in rounds:
            idx = row["round"]
            if idx in self.seen: continue
            file = self.root/("r%03d"%idx)/"games.jsonl.rankings.json"
            if not file.exists(): continue
            data = read(file)
            if data["games"]!=row["games"]: raise ValueError("Incomplete rank counts")
            for category in CATEGORIES:
                for key,(wins,appearances) in data[category].items():
                    target = self.counts[category][key]
                    target[0] += wins
                    target[1] += appearances
            self.seen.add(idx)
            self.games += data["games"]
            changed = True
        if changed or self.rankings is None:
            out = {"games":self.games,"minimum":20}
            for group,rows in self.counts.items():
                def score(item):
                    key,(wins,n)=item
                    rate=wins/n
                    lower=(rate+1.96**2/(2*n)-1.96*math.sqrt(rate*(1-rate)/n+1.96**2/(4*n*n)))/(1+1.96**2/n)
                    return (-lower,-n,key)
                top=sorted((x for x in rows.items() if x[1][1]>=out["minimum"]),key=score)[:10]
                out[group]=[{"codes":key.split("|"),"names":[self.cards[c]["name"] for c in key.split("|")],
                             "wins":wins,"games":n} for key,(wins,n) in top]
            self.rankings=out
        return self.rankings

    def storage(self):
        if time.monotonic()-self.disk_time>=20:
            usage=shutil.disk_usage(self.root)
            sizes={"rollouts":0,"checkpoints":0,"other":0}
            for folder,_,files in os.walk(self.root):
                for name in files:
                    try: size=(Path(folder)/name).stat().st_size
                    except FileNotFoundError: continue
                    bucket="rollouts" if name=="games.jsonl" else "checkpoints" if name in ("model.json","catalog-candidate.json.gz") else "other"
                    sizes[bucket]+=size
            full=self.root.resolve()
            self.disk={"volume":full.anchor,"path":str(full.relative_to(Path.cwd())) if full.is_relative_to(Path.cwd()) else str(self.root.name),
                       "total":usage.total,"used":usage.used,"free":usage.free,"runBytes":sum(sizes.values()),**sizes}
            self.disk_time=time.monotonic()
        return self.disk

    def inspect(self,s):
        selected=s.get("candidate") if s["phase"]=="finished" else s.get("latest")
        path=self.root/(selected or "start")/"model.json"
        report=self.root/"summary.json"
        summary=read(report) if s["phase"]=="finished" and report.exists() else {}
        held=summary.get("holdout",{})
        spec=self.model(path) if path.exists() else None
        profile_path=self.root/"inference-profile.json"
        profile=read(profile_path) if spec and profile_path.exists() else {}
        benchmark=Path("data/training/catalog-astra-medium-three/results.json")
        astra=read(benchmark) if spec and benchmark.exists() else {}
        medium=None
        if spec and astra.get("modelSha256")==spec["sha"] and astra.get("opponent")=="gpt-6.2-astra" and astra.get("effort")=="medium":
            medium={"wins":astra["wins"],"games":len(astra["games"])}
        return {"rankings":self.leaderboard(s["rounds"]),"storage":self.storage(),
                "modelInfo":{"checkpoint":selected or "start","selected":spec,
                             "cpuProfile":profile if spec and profile.get("sha256")==spec["sha"] else None,
                             "released":self.released},"legacyAstra":self.historical,
                "comparison":{"astraMedium":medium,"interval":held.get("winRate95PctDealBootstrap"),"pairedP":held.get("pairedChange",{}).get("oneSidedSignP"),
                    "replayFinal":summary.get("replayLessons",{}).get("final"),
                    "offlineOpponent":summary.get("replayLessons",{}).get("offlineOpponent",{}).get("final"),
                    "promotion":summary.get("promotedForFutureTraining")}}
