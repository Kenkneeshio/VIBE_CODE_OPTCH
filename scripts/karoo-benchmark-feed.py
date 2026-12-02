"""Follow the four local spectator feeds and publish one private phone scoreboard."""
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from neural_publication import publish_bytes

ROOT=Path(__file__).resolve().parents[1]
PREFIX="karoo-mirror-20261201"
ARMS=[("engine","Engine vs model"),("deepseek","Model vs DeepSeek"),("self","Model vs model"),("astra","Model vs Astra")]
BASE=ROOT/"public/benchmark-tables"
OUTPUT=BASE/PREFIX/"status.json"
OUTPUT.parent.mkdir(parents=True,exist_ok=True)
def read(path):return json.loads(path.read_bytes())
def main():
    configs=[(arm,label,read(ROOT/"data/training"/(PREFIX+"-"+arm)/"schedule.json")) for arm,label in ARMS]
    while True:
        games=[]
        totals=[]
        for arm,label,s in configs:
            series=PREFIX+"-"+arm
            wins=completed=0
            for table,g in enumerate(s["games"],1):
                source=BASE/series/(str(table)+".json")
                f=read(source) if source.exists() else {}
                a="Model A" if arm=="self" else "OPAI"
                def name(seat):return s["opponentName"] if seat==g["opponentSeat"] else a
                done=bool(f.get("winner")) and (ROOT/"data/training"/series/("game-"+str(table)+".result.json")).exists()
                completed+=int(done)
                if done and f["winner"]!=g["opponentSeat"]:wins+=1
                games.append(dict(match=len(games)+1,table=table,series=series,arm=arm,mode=label,deck="Karoo",revision=f.get("revision",0),
                                  first=name("p1"),turn=f.get("turn",1),winner=name(f["winner"]) if done else None))
            totals.append(dict(arm=arm,label=label,complete=completed,total=len(s["games"]),wins=wins))
        money=ROOT/".cache"/(PREFIX+"-deepseek")/"provider-calls.jsonl"
        receipts=[json.loads(line) for line in money.read_bytes().splitlines(keepends=True) if line.endswith(b"\n")] if money.exists() else []
        billed=[r["cost"] for r in receipts if r.get("costSource")=="provider-billed" and r.get("cost") is not None]
        complete=sum(s["complete"] for s in totals)
        result=dict(updated=datetime.now(timezone.utc).isoformat(),state="Verified" if complete==100 else "Playing",gameCount=100,
                    checkpoint=configs[0][2]["checkpointRound"],games=games,groups=totals,providerDecisionsReturned=len(receipts),
                    billedUSD=sum(billed),billedReceipts=len(billed))
        if not publish_bytes(OUTPUT,json.dumps(result).encode()):continue
        if complete==100:return
        time.sleep(2)
if __name__=="__main__":main()
