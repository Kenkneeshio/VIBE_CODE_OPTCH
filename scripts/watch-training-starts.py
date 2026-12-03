"""Publish the two local training arms without changing the shared game monitor."""
from datetime import datetime
from html import escape
import json
from pathlib import Path
import sys
import time

from neural_publication import publish_bytes


def read(path):
    try:return json.loads(path.read_bytes())
    except (OSError,ValueError):return {}


def render(root):
    cfg=read(root/"experiment.json")
    progress=read(root/"progress.json")
    stage=progress.get("stage","starting")
    rows=[]
    out=Path("public/benchmark-tables/training-starts")
    chart=root.name+"-curves.png"
    if (out/chart).exists():
        url=escape(chart,quote=True)
        rows.append(f'<a href="{url}"><img style="width:100%;height:auto" src="{url}" alt="Continued and fresh OPAI engine win rates over training minutes and completed games, with independent holdout results"></a>')
    for arm,label in (("warm","Replay-trained challenger"),("scratch","Randomly initialized model")):
        folder=root/arm/root.name
        s=read(folder/"status.json")
        rounds=s.get("rounds",[])
        active=progress.get("arm")==arm and stage=="training"
        elapsed=0
        if s.get("started"):
            elapsed=min(cfg["secondsPerArm"],max(0,s.get("trainingStopped",time.time())-s["started"]-s.get("downtimeSeconds",0)))
        phase=("Evaluated" if s.get("holdoutGames") else s.get("phase","Waiting"))
        rows.append(f"<section><h2>{label}</h2><p>{escape(phase)} · {elapsed/60:.1f} / {cfg['secondsPerArm']/60:.0f} minutes</p>"
                    f"<progress max='{cfg['secondsPerArm']}' value='{elapsed}'></progress>"
                    f"<dl><dt>Completed games</dt><dd>{s.get('games',0):,}</dd><dt>Decisions</dt><dd>{s.get('decisions',0):,}</dd>"
                    f"<dt>Completed rounds</dt><dd>{len(rounds)}</dd><dt>Accepted updates</dt><dd>{sum(r['epoch']>0 for r in rounds)}</dd>"
                    f"<dt>Decks played</dt><dd>{s.get('distinctDecks',0):,}</dd></dl></section>")
    results=read(root/"results.json")
    for name,title in (("raw","After self-play"),("afterReplay","After replay training")):
        if results:
            r=results[name]["leaders"]["OP18-001"]
            rows.append(f"<section><h2>{title}</h2><p>Karoo mirrors · challenger {r['wins']} wins · fresh model {r['referenceWins']} wins · paired p = {r['pairedSignP']:.3g}</p></section>")
    date=datetime.now().astimezone().strftime("%b %d, %I:%M:%S %p %Z")
    page=f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="15">
    <title>OPAI training comparison</title><style>body{{background:#101820;color:#f4f6f8;font:1rem/1.45 system-ui;max-width:46rem;margin:auto;padding:1rem}}h1{{line-height:1.2}}h2{{font-size:1.15rem}}section{{background:#192933;border-radius:.6rem;padding:.8rem 1.1rem;margin:.8rem 0}}progress{{width:100%;accent-color:#55daa8}}dl{{display:grid;grid-template-columns:1fr auto}}dd{{font-variant-numeric:tabular-nums}}small{{color:#aebec8}}</style>
    <h1>OPAI training comparison</h1><p>{escape(stage.replace("-"," ").capitalize())} · Local RTX 3090</p>{''.join(rows)}
    <small>Updated {escape(date)} · Same tournament schedule and architecture · No paid games</small></html>"""
    out.mkdir(exist_ok=True,parents=True)
    if not publish_bytes(out/"index.html",page.encode()):raise OSError("Could not publish comparison")
    return stage


if __name__=="__main__":
    while render(Path(sys.argv[1])) not in ("finished","interrupted"):
        time.sleep(10)
