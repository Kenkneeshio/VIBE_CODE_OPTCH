"""Refresh the local fixed-exam history and both the interactive and printable graph."""
import argparse
import json
import subprocess
from collections import defaultdict
from pathlib import Path
from importlib.util import module_from_spec, spec_from_file_location

spec = spec_from_file_location("inventory", Path(__file__).with_name("opai-version-inventory.py"))
inventory = module_from_spec(spec)
spec.loader.exec_module(inventory)
ROOT, CACHE, PUBLIC, read = inventory.ROOT, inventory.CACHE, inventory.PUBLIC, inventory.read
LEDGER = PUBLIC / "opai-version-history.json"


def collect():
    versions = inventory.inventory()
    CACHE.mkdir(parents=True, exist_ok=True)
    job = CACHE / "jobs.json"
    job.write_text(json.dumps([dict(sha=s, path=v["paths"][0]) for s, v in versions.items()]))
    subprocess.run(["node", "scripts/astra-version-exam.mjs", job, CACHE], cwd=ROOT, check=True)
    definitions, totals = {}, defaultdict(lambda: defaultdict(lambda: [0, 0]))

    def define(key, label, group, unit, description):
        definitions[key] = dict(label=label, group=group, unit=unit, description=description)

    def add(sha, key, numerator, count):
        if sha in versions and count:
            totals[sha][key][0] += numerator
            totals[sha][key][1] += count

    for key, label in [("agreement","Astra move agreement"),("logLoss","Astra move log loss")]:
        define(key, label, "Astra exam", "%" if key=="agreement" else "nats", "Ten archived games, weighted equally. Lower log loss means more probability assigned to Astra’s choice.")
    stages = ("opening", "middle", "late")
    for stage, turns in zip(stages, ("1–4", "5–8", "9+")):
        define("agreement-"+stage, stage.title()+" move agreement", "Astra exam", "%", "Astra actions matched in turns "+turns+", weighted by decision.")
    rubric = read(CACHE / "rubric.json")
    tactical = {t[0] for t in rubric[5:25]}
    for key, label, meaning, use in rubric:
        if key == "coverage":
            for stage in stages:
                define("sc-coverage-"+stage, stage.title()+" decision coverage", "Training scorecard", "%", meaning)
        else:
            unit = {"gain":"wins/deal","kl":"nats","brier":"Brier"}.get(key,"%")
            define("sc-"+key, label, "Training scorecard", unit, meaning)
        if key in tactical:
            define("choice-"+key, label, "Tactical exam", "%", meaning+". Scored on frozen Astra positions where the chosen action qualifies.")
    for sha, version in versions.items():
        e = read(CACHE / (sha+".json"))
        assert e["sha"] == sha
        for key,(num,n) in e["totals"].items():
            assert key in definitions
            add(sha,key,num,n)

    for path in (ROOT / "data/neural").rglob("scorecard-*.json"):
        d = read(path)
        for key, val in d["metrics"].items():
            sha = d["benchmarkModel"] if key in {"win","first","second","gain"} else d.get("fitModel") if key=="kl" else d["behaviorModel"]
            if val["value"] is None:
                continue
            if key == "coverage":
                for stage, m in val["value"].items(): add(sha,"sc-coverage-"+stage,m["count"],val["n"])
            else: add(sha,"sc-"+key,val["sum"],val["n"])

    seen_games = set()
    for group in ("development","holdout","other"):
        for label in ("all","first","second"):
            define("engine-"+group+"-"+label, "Engine "+group+" · "+label, "Engine games", "%", "Completed games against the programmed engine; duplicates removed by deal, seat and engine. Deck and seed pools vary across runs.")
    roots = [ROOT / "runtime/training", ROOT / "data/neural", ROOT / ".cache"]
    for root in roots:
        for path in root.rglob("paired-*.json"):
            d = read(path)
            if not isinstance(d,dict) or d.get("baseline")!="localopaienginev0" or d.get("unfinished",1):continue
            sha,seed = d.get("modelSha256"),str(d.get("seedSet","")).lower()
            group = "holdout" if "holdout" in seed or "final" in seed else "development" if "dev" in seed else "other"
            for game in d.get("games",[]):
                key=(sha,game["seed"],game["seat"],game["first"],d.get("menuRevision"),d.get("layout"),d.get("engineVersion"),tuple(game.get("decks") or []))
                if key in seen_games:continue
                seen_games.add(key)
                won = int(game["winner"]==game["seat"])
                for seat in ("all","first" if game["seat"]==game["first"] else "second"):add(sha,"engine-"+group+"-"+seat,won,1)

    training = ROOT / "runtime/training"
    for key,label,unit in [("kl","Policy drift","nats"),("brier","Value prediction error","Brier"),("clipFraction","Clipped PPO updates","%"),("loss","Validation objective","loss"),("surrogate","Validation surrogate","score")]:
        define("fit-"+key,label,"Optimizer",unit,"Validation decisions from selected PPO epochs, weighted by sample count. The value error belongs to the behavior model used for collection.")
    paths = {alias:sha for sha,v in versions.items() for alias in v["paths"]}
    seen_fits=set()
    for file in training.rglob("ppo-metrics.json"):
        rel=(file.parent/"model.json").relative_to(ROOT).as_posix()
        sha=paths.get(rel)
        if not sha:continue
        import hashlib
        raw=file.read_bytes()
        ident=(sha,hashlib.sha256(raw).digest())
        if ident in seen_fits:continue
        seen_fits.add(ident)
        d=json.loads(raw); n=d.get("validationDecisions",0)
        row=next((e.get("validation",{}) for e in d.get("epochs",[]) if e.get("epoch")==d.get("bestEpoch")),d.get("initial",{}))
        for k in ("kl","clipFraction","loss","surrogate"):
            if k in row:add(sha,"fit-"+k,row[k]*n,n)
        b=(d.get("valueBaseline") or {}).get("validationBrier")
        if b is not None:add(d.get("sourceSha256"),"fit-brier",b*n,n)

    live={}
    for folder in sorted((ROOT/"data/training").glob("*/schedule.json")):
        schedule=read(folder)
        if not schedule.get("neuralCheckpoint") or schedule.get("shadowOnly"):continue
        sha=schedule["policySha256"]
        name="Astra" if schedule["model"]=="gpt-6.2-astra" else "DeepSeek" if schedule.get("provider")=="openrouter" else None
        if not name:continue
        opponent=name+" "+schedule["reasoning"].title()
        for k,label,unit in [("wins","Win rate","%"),("first","Going-first wins","%"),("second","Going-second wins","%"),("life","Life deficit","cards"),("hand","Hand deficit","cards"),("characters","Character deficit","cards"),("turn","Final turn","turns")]:
            define(opponent+"-"+k,opponent+" · "+label,"Live matches",unit,"Completed, replay-verified matches. Deficits are opponent minus OPAI at game end.")
        summary=folder.parent/"results.json"
        records=read(summary)["games"] if summary.exists() else [read(f)["games"][0] for f in sorted(folder.parent.glob("game-*.result.json"))]
        for game in records:
            won=int(game["winner"]=="OPAI")
            add(sha,opponent+"-wins",won,1)
            add(sha,opponent+("-first" if game["first"]=="OPAI" else "-second"),won,1)
            add(sha,opponent+"-turn",game["turn"],1)
            foe=game["final"].get("astra") or game["final"]["opponent"]
            for k in ("life","hand","characters"):add(sha,opponent+"-"+k,foe[k]-game["final"]["opai"][k],1)
            live.setdefault(sha,[]).append(dict(opponent=opponent,leader=game["name"],won=won,first=game["first"],turn=game["turn"],archive=folder.parent.name,game=game["game"]))

    released=read(ROOT/"data/neural/localopaimodelv0/catalog-20261201/summary.json")
    labels={d["modelSha256"]:name for name,d in [(n,released["replayLessons"][k]) for n,k in [("Catalog baseline","before"),("Astra warm-up","after"),("r120 · catalog candidate","final")]]}
    for k in ("before","after","final"):
        ref=released["replayLessons"][k]; numerator,n=totals[ref["modelSha256"]]["agreement"]
        assert abs(numerator/n-ref["gameWeightedAccuracy"])<1e-9
    rows=[]
    for sha,v in sorted(versions.items(),key=lambda item:(item[1]["saved"],item[0])):
        aliases=sorted(v["paths"],key=lambda p:(not p.startswith("data/neural/"),"interrupted" in p,".cache" in p,len(p),p))
        path=aliases[0].removesuffix(".gz").removesuffix(".json")
        name=path.rsplit("/",1)[0].replace("data/neural/localopaimodelv0/","").replace("runtime/training/","").replace(".cache/","")
        name=name.replace("catalog-astra-six-hour-20261201-083628/","Dec 1 catalog · ").replace("catalog-selfplay-20261130-220625/","Nov 30 catalog · ")
        values={key:[round(num/n,8),n] for key,(num,n) in totals[sha].items() if n}
        rows.append(dict(sha=sha,name=labels.get(sha,name),saved=int(v["saved"]),encoder=v["encoder"],aliases=aliases,values=values,games=live.get(sha,[])))
    return dict(schema=1,metrics=definitions,versions=rows,exam=read(ROOT/"scripts/astra-exam-games.json"),featured=released["checkpointSha256"])


def plot(data):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import MaxNLocator
    rows=data["versions"]
    fig,(ax,live)=plt.subplots(2,1,figsize=(11,6),gridspec_kw={"height_ratios":[3,1]},sharex=True)
    fig.subplots_adjust(left=.085,right=.97,bottom=.18,top=.82,hspace=.42)
    fig.text(.085,.92,"OPAI against Astra across saved model versions",size=21,weight="bold",color="#18334c")
    fig.text(.085,.86,f"{len(rows)} distinct checkpoints   ·   Same 713 recorded choices from ten games   ·   Branches ordered by earliest saved copy",size=10)
    for key,label,color in [("agreement","Whole game","#166a60"),("agreement-opening","Turns 1–4","#3865a5"),("agreement-middle","Turns 5–8","#bc681e")]:
        points=[(i+1,100*r["values"][key][0]) for i,r in enumerate(rows) if key in r["values"]]
        ax.scatter(*zip(*points),s=9,alpha=.72,label=label,color=color)
    ax.legend(frameon=False,loc="lower left",ncol=3,fontsize=9)
    ax.set_ylabel("Matching choices (%)");ax.set_ylim(0,100)
    for i,r in enumerate(rows,1):
        if "Astra Medium-wins" in r["values"]:
            rate,n=r["values"]["Astra Medium-wins"];live.scatter(i,rate*100,s=55,color="#893c62")
            live.annotate(f"{round(n*rate)}/{n} wins",(i,rate*100),xytext=(0,8),textcoords="offset points",ha="center",fontsize=9)
    live.set_ylim(-15,110);live.set_yticks([0,100]);live.set_ylabel("Live wins (%)");live.set_xlabel("Checkpoint number in version history")
    live.xaxis.set_major_locator(MaxNLocator(integer=True,nbins=12))
    for a in (ax,live):
        a.spines[["top","right","left"]].set_visible(False);a.grid(axis="y",alpha=.18);a.set_axisbelow(True)
    fig.text(.085,.045,"Only completed Astra Medium matches appear in the lower panel. Open the interactive graph for every metric and checkpoint.",size=9)
    from io import BytesIO
    from neural_publication import publish_bytes
    buf=BytesIO()
    fig.savefig(buf,format="png",dpi=160);plt.close(fig)
    if not publish_bytes(PUBLIC/"astra-progress.png",buf.getvalue()):raise OSError("Could not publish overview graph")


def refresh():
    import sqlite3
    from contextlib import closing
    from neural_publication import publish_bytes
    CACHE.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(CACHE/"publishing.sqlite",timeout=180)) as mutex:
        mutex.execute("BEGIN IMMEDIATE")
        data=collect()
        if LEDGER.exists():
            prior=read(LEDGER)
            # Retain measured history when a training drive is archived or when rebuilding from a clean checkout.
            if prior.get("schema")==data["schema"] and prior["exam"]==data["exam"]:
                by_sha={v["sha"]:v for v in data["versions"]}
                for old in prior["versions"]:
                    row=by_sha.setdefault(old["sha"],old)
                    if row is old:continue
                    row["saved"]=min(row["saved"],old["saved"])
                    row["aliases"]=list(dict.fromkeys(row["aliases"]+old["aliases"]))
                    for key,measure in old["values"].items():
                        if key in data["metrics"] and measure[1]>row["values"].get(key,[0,0])[1]:row["values"][key]=measure
                    games={(g["archive"],g["game"]):g for g in old["games"]+row["games"]}
                    row["games"]=list(games.values())
                data["versions"]=sorted(by_sha.values(),key=lambda r:(r["saved"],r["sha"]))
        assert publish_bytes(LEDGER,json.dumps(data,separators=(",",":"),ensure_ascii=False).encode())
        plot(data)
        print(f'{len(data["versions"])} checkpoints, {len(data["metrics"])} metrics')


def follow(root):
    import time
    last=None
    while True:
        s=read(root/"status.json")
        token=(len(s.get("rounds",[])),s["phase"] in ("failed","finished"))
        if last!=token:
            refresh()
            last=token
        if token[1]:return
        time.sleep(120)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--render-only",action="store_true")
    parser.add_argument("--follow",type=Path)
    args=parser.parse_args()
    if args.render_only: plot(read(LEDGER))
    elif args.follow: follow(args.follow)
    else: refresh()
