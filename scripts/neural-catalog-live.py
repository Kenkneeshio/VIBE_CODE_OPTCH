"""Publish a phone-readable snapshot of a local catalog run without browser scripts."""
import argparse
import html
import json
from pathlib import Path
import time
from neural_publication import publish_bytes

def follow(root):
    dest=Path("public/training-status.html")
    cards=json.loads(Path("data/cards.json").read_bytes())
    decks=json.loads((root/"decks.json").read_bytes())["decks"]
    seen=mirrors=same=0
    recent=[]
    while True:
        s=json.loads((root/"status.json").read_bytes())
        for r in s["rounds"][seen:]:
            m=json.loads((root/("r%03d"%r["round"])/"games.jsonl.meta.json").read_bytes())
            for i,j in m["deckSchedule"]:
                a,b=decks[i]["leader"],decks[j]["leader"]
                mirrors+=int(i==j)
                same+=int(a==b)
                recent.append((cards[a]["name"],cards[b]["name"]))
            seen+=1
            recent=recent[-5:]
        esc=html.escape
        phase={"collect":"Playing random deck matchups","fit":"Updating neural weights","audit":"Checking game replays","finished":"Training complete"}.get(s["phase"],"Testing the model against the engine")
        rows="".join("<li>"+esc(a)+" vs "+esc(b)+"</li>" for a,b in reversed(recent))
        minutes=(s.get("trainingStopped",time.time())-s["started"]-s.get("downtimeSeconds",0))/60
        page=f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="15"><title>OPAI training</title><link rel="stylesheet" href="/style.css"></head><body><main><a href="/">OP Sim Game</a><h1>OPAI training</h1><p><a href="/dual-training.html">Live 1v1 and Buddy Battle training</a></p><h2>{phase}</h2><p>{minutes:.1f} minutes · Round {len(s['rounds'])} completed · Updated {time.strftime('%H:%M:%S %Z')}</p><p><strong>{s['games']:,} training games</strong> · {s['decisions']:,} neural decisions · {s['distinctDecks']:,} of {len(decks):,} distinct decks played.</p><h2>Matchups</h2><p>{s['games']-same:,} games between different Leader cards. {same:,} games with the same Leader card, including {mirrors:,} with identical lists.</p><ul>{rows}</ul><h2>Against the programmed engine</h2><p>Starting policy {s.get('initialDevWins','…')}/96 wins · Best checkpoint {s.get('bestDevWins','…')}/96 on the same development deals.</p>"""
        opt=s.get("optimization",{})
        if opt.get("status")=="running":page+="<p>Challenger optimization · "+esc(opt["stage"])+"</p>"
        if opt.get("status")=="verified" and str(opt.get("report","")).startswith("/benchmark-tables/"):
            page+='<p><a href="'+esc(opt["report"],quote=True)+'">Open this run’s challenger exam</a></p>'
        if s["phase"]=="finished":
            page+=f"<p>Fresh test deals · Candidate {s['candidateWins']}/{s['holdoutGames']} wins · Starting model {s['referenceWins']}/{s['holdoutGames']} wins.</p>"
        page+="<p>Updates every 15 seconds.</p></main></body></html>"
        publish_bytes(dest,page.encode())
        if s["phase"] in ("finished","failed") or time.time()>s["started"]+s.get("downtimeSeconds",0)+s["trainingSeconds"]+1800:break
        time.sleep(5)

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("folder",type=Path);follow(p.parse_args().folder)
