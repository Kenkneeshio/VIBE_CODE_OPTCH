"""Summarize a finished catalog self-play hour using the recorded seat-swapped deals."""
import argparse
import gzip
import json
import math
import hashlib
import random
import runpy
import subprocess
from collections import Counter, defaultdict
from pathlib import Path


def read(path):
    return json.loads(path.read_bytes())


def report(root):
    state=read(root/"status.json")
    if state["phase"]!="finished":
        raise ValueError("Holdout must finish before reporting strength")
    book=read(root/"decks.json")["decks"]
    label="paired-"+root.name+"-holdout.json"
    reference=read(root/"start"/label)
    folder=root/state["candidate"]
    final=read(folder/label)
    compare=runpy.run_path(str(Path(__file__).with_name("neural-compare.py")))["compare"]
    progress=compare(reference,final)
    by_seed=defaultdict(list)
    by_leader=defaultdict(Counter)
    ids={d["id"]:d["leader"] for d in book}
    for g in final["games"]:
        seat=0 if g["seat"]=="p1" else 1
        won=int(g["winner"]==g["seat"])
        by_seed[g["seed"]].append(won)
        counts=by_leader[ids[g["decks"][seat]]]
        counts["games"]+=1
        counts["wins"]+=won
    pair_values=[sum(x)/2 for x in by_seed.values()]
    rng=random.Random(620)
    bootstrap=sorted(sum(rng.choices(pair_values,k=len(pair_values)))/len(pair_values) for _ in range(5000))
    branches=contrasts=kept=0
    seat_counts=Counter()
    for r in state["rounds"]:
        sub=root/("r%03d"%r["round"])
        m=read(sub/"games.jsonl.meta.json")
        branches+=m["branches"];contrasts+=m["contrasts"];kept+=int(r["epoch"]>0)
        seat_counts.update(i for pair in m["deckSchedule"] for i in pair)
    elapsed=state["trainingStopped"]-state["started"]-state.get("downtimeSeconds",0)
    model=(folder/"model.json").read_bytes()
    params=sum(len(l["bias"])+sum(map(len,l["weight"])) for l in json.loads(model)["layers"])
    result={"candidate":folder.name,"parameters":params,"trainingSeconds":elapsed,"games":state["games"],
            "trainingGamesPerHour":state["games"]*3600/elapsed,"decisions":state["decisions"],"actions":state["moves"],
            "distinctDecks":len(seat_counts),"availableDecks":len(book),"leaderCount":len({book[i]["leader"] for i in seat_counts}),
            "fewestSeatsPerList":min((seat_counts.get(i,0) for i in range(len(book))),default=0),"mostSeatsPerList":max(seat_counts.values(),default=0),
            "rounds":len(state["rounds"]),"selectedUpdateRounds":kept,"comparedMovePairs":branches,"differentBranchOutcomes":contrasts,
            "holdout":{"games":len(final["games"]),"pairedDeals":len(by_seed),"candidateWins":final["modelWins"],
                       "startingWins":reference["modelWins"],"firstSeatWins":sum(g["winner"]==g["seat"]=="p1" for g in final["games"]),
                       "secondSeatWins":sum(g["winner"]==g["seat"]=="p2" for g in final["games"]),
                       "winRate95PctDealBootstrap":[bootstrap[124],bootstrap[4874]],"pairedChange":progress,"leaderRecords":dict(by_leader)},
            "hardware":state["hardware"],"paidCalls":state["paidCalls"]}
    samples=[]
    for path in sorted(root.glob("hardware*.jsonl")):
        samples.extend(json.loads(line) for line in path.read_bytes().splitlines() if line.endswith(b"}"))
    def hardware(rows):
        seconds=sum(r["seconds"] for r in rows)
        return {k:round(sum(r["seconds"]*r[k] for r in rows)/seconds,2) for k in ("cpu","ram","gpu","vramMiB")} if seconds else {}
    samples=[r for r in samples if all(r.get(k) is not None for k in ("cpu","ram","gpu","vramMiB"))]
    result["averageHardwareAllSegments"]=hardware(samples)
    result["averageHardwareHighLoadTarget"]=hardware([r for r in samples if r.get("targets",{}).get("vram")==95])
    result["allFourAt90Samples"]=sum(min(r["cpu"],r["ram"],r["gpu"],r["vramMiB"]/24576*100)>=90 for r in samples)
    result["tournamentGames"]=sum(row["games"] for row in state["rounds"] if read(root/("r%03d"%row["round"])/"games.jsonl.meta.json").get("tournaments"))
    compressed=gzip.compress(model,mtime=0)
    (root/"catalog-candidate.json.gz").write_bytes(compressed)
    champion=root.parent/"catalog-champion.json.gz"
    qualifies=(progress["oneSidedSignP"]<.05 and final["modelWins"]>reference["modelWins"] and bootstrap[124]>.5)
    result["promotedForFutureTraining"]=False
    if qualifies:
        lock=root.parent/"catalog-promotion.lock"
        try:
            with lock.open("x") as f:
                try:
                    if not champion.exists() or hashlib.sha256(gzip.decompress(champion.read_bytes())).hexdigest()==reference["modelSha256"]:
                        tmp=champion.with_suffix(".tmp");tmp.write_bytes(compressed);tmp.replace(champion)
                    result["promotedForFutureTraining"]=gzip.decompress(champion.read_bytes())==model
                finally:f.close();lock.unlink(missing_ok=True)
        except FileExistsError:pass
    if state.get("wholeTournamentBatches"):
        result["policyBatchUnit"]="one complete tournament"
        result["gamesPerOptimizerStep"]=sorted({r["optimizerBatch"]["gamesPerStep"] for r in state["rounds"]})
        result["recoveryBlocks"]=state.get("completedBlocks",[])
        result["roundsUsingTrainingAdvantageScale"]=[r["round"] for r in state["rounds"]
            if read(root/f"r{r['round']:03d}"/"ppo-metrics.json").get("valueBaseline",{}).get("trainingAdvantageRms") is not None]
    if state.get("replayLessons"):
        lessons=root/"lessons"
        subprocess.run(["node","scripts/neural-replay-exam.mjs",lessons,folder/"model.json",lessons/"exam-final.json"],check=True,stdout=subprocess.DEVNULL)
        for tag,model in [("baseline",root/"start"/"model.json"),("warm",lessons/"model.json"),("final",folder/"model.json")]:
            subprocess.run(["node","scripts/neural-replay-opponent.mjs",model,lessons/"model.json",lessons/("opponent-"+tag+".json")],check=True,stdout=subprocess.DEVNULL)
        result["replayLessons"]={**state["replayLessons"],"final":read(lessons/"exam-final.json"),
            "offlineOpponent":{tag:read(lessons/("opponent-"+tag+".json")) for tag in ("baseline","warm","final")}}
        checks=read(root/"astra-checks.json") if (root/"astra-checks.json").exists() else {}
        verified=[g for g in checks.get("games",[]) if g["state"]=="verified"]
        checkpoint=hashlib.sha256((folder/"model.json").read_bytes()).hexdigest()
        selected=[g for g in verified if g["sha"]==checkpoint]
        result["liveAstraMilestones"]={"targets":[.25,.5],"freshGames":len(verified),
            "selectedCheckpointGames":len(selected),"selectedCheckpointWins":sum(g["winner"]=="OPAI" for g in selected),
            "verified":[],"games":verified,"sampling":"Periodic development checkpoints on rotating mirrors"}
    (root/"summary.json").write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    args=parser.parse_args()
    print(json.dumps(report(args.folder),indent=2))
