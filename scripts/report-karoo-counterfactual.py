"""Publish reproducible evidence and a compact phone report after all paired tests finish."""
import os
import collections, datetime, gzip, hashlib, html, json, math, shutil
from pathlib import Path

src=Path(os.getenv("OPAI_CF_WORK","runtime/training/karoo-counterfactual-20261202"))
dest=Path(os.getenv("OPAI_CF_REPORT","data/training/karoo-counterfactual-20261202"))
web=Path(os.getenv("OPAI_CF_WEB","public/benchmark-tables/karoo-counterfactual"))
for folder in (dest,web):folder.mkdir(parents=True,exist_ok=True)
def read(name):return json.loads((src/name).read_bytes())
def output(name,obj): (dest/name).write_text(json.dumps(obj,indent=2),encoding="utf8")
def paired(deltas):
    pos=sum(d>0 for d in deltas);neg=sum(d<0 for d in deltas);n=pos+neg
    return dict(better=pos,tied=len(deltas)-n,worse=neg,
                signTestP=min(1,2*sum(math.comb(n,i) for i in range(min(pos,neg)+1))/2**n) if n else 1.)
arena=read("arena.json");review=read("review-summary.json");fit=read("fit.json")
assert len({r["key"] for r in review})==100 and sum(len(r["pairs"])*2 for r in review)==2400
assert len({r["seed"] for r in arena})==136
assert not {r["group"] for r in review if r["split"]=="fit"} & {r["group"] for r in review if r["split"]!="fit"}
strong=collections.Counter(("paid" if r["net"]>0 else "local") if r["clear"] else "unresolved" for r in review)
leaders={"OP18-001":"Karoo","OP06-022":"Yamato","OP11-041":"Nami","OP18-021":"Franky"}
results={}
for id,label in leaders.items():
    games=[r for r in arena if r["leader"]==id]
    mirror=id=="OP18-001"
    assert len(games)==(100 if mirror else 12)
    flat=[g for deal in games for g in deal["results"]]
    def wins(version):return sum(g["win"] for g in flat if g["version"]==version)
    def delta(deal):
        counts=collections.Counter(g["version"] for g in deal["results"] if g["win"])
        return counts["challenger"]-(2-counts["challenger"] if mirror else counts["baseline"])
    results[label]={"gamesPerPolicy":len(games)*2,"challengerWins":wins("challenger"),
                    "baselineWins":(len(flat)-wins("challenger") if mirror else wins("baseline")),
                    "challengerFirstWins":sum(g["win"] for g in flat if g["version"]=="challenger" and g["seat"]=="p1"),
                    "paired":paired([delta(deal) for deal in games])}
modelHashes={}
for name in ("baseline","challenger"):
    raw=(src/(name+".json")).read_bytes()
    modelHashes[name]=hashlib.sha256(raw).hexdigest()
    (dest/(name+".json.gz")).write_bytes(gzip.compress(raw,mtime=0))
for name in ("arena.json","fit.json","review-summary.json","baseline-info.json"):shutil.copyfile(src/name,dest/name)
run=json.loads((Path(os.getenv("OPAI_CF_TRAINING","runtime/training/karoo-independent-8h-20261202"))/"status.json").read_bytes())
bench=[json.loads(f.read_bytes()) for f in Path("data/training").glob("karoo-batch-eval-20261202-*/results.json")] if Path(os.getenv("OPAI_CF_TRAINING","karoo-independent-8h-20261202")).name=="karoo-independent-8h-20261202" else []
report=dict(updated=datetime.datetime.now().astimezone().isoformat(),baseline=read("baseline-info.json"),policies=modelHashes,
            selfPlay={k:run.get(k) for k in ("phase","games","decisions","moves","best","bestDevWins","referenceWins","candidateWins","holdoutGames")},
            batches=len(run["rounds"]),unchangedEpochs=sum(r["epoch"]==0 for r in run["rounds"]),
            paidHistory={"games":len(bench),"wins":sum(r["wins"] for r in bench)},newPaidCalls=0,
            reviewed=dict(strong),splits=dict(collections.Counter(r["split"] for r in review)),arena=results)
output("results.json",report)
def esc(s):return html.escape(str(s))
table="".join(f"<tr><th>{label}</th><td>{r['challengerWins']}/{r['gamesPerPolicy']}</td><td>{r['baselineWins']}/{r['gamesPerPolicy']}</td><td>{r['paired']['better']} / {r['paired']['tied']} / {r['paired']['worse']}</td></tr>" for label,r in results.items())
examples="".join("<details><summary>"+esc(r["category"]+" · game "+str(r["game"])+", move "+str(r["revision"]))+"</summary><p>Previous moves: "+esc(" → ".join(p["seat"]+" "+p["action"] for p in r["leadIn"]))+"</p><p>DeepSeek: "+esc(r["paid"])+"<br>Local: "+esc(r["local"])+"</p><p>Only DeepSeek won: "+str(r["paidOnly"])+" · Only local won: "+str(r["localOnly"])+" · Same outcome: "+str(12-r["paidOnly"]-r["localOnly"])+"</p></details>" for r in sorted(review,key=lambda r:-abs(r["net"])))
page=f"""<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>Karoo challenger exam</title><style>body{{background:#11202a;color:#f5f7f8;font:16px/1.5 system-ui;max-width:56rem;margin:1rem auto;padding:0 .7rem}}table{{width:100%;border-collapse:collapse}}td,th{{text-align:left;padding:.3rem;border-bottom:1px solid #577}}details{{padding:.3rem}}a{{color:#9de6d7}}</style><h1>Karoo challenger exam</h1><p>Frozen baseline {report['baseline']['round']} · {esc(report['updated'])}</p><table><tr><th>Opponent deck<th>Challenger wins<th>Baseline wins<th>Deals better / tied / worse</tr>{table}</table><p>Karoo is direct head-to-head. For other leaders both policies pilot Karoo against the same frozen opponent on the same deals.</p><p>Reviewed 100 decisions with 12 paired continuations each. The recorded DeepSeek choice led clearly in {strong['paid']} positions and the local choice in {strong['local']}. {strong['unresolved']} were inconclusive.</p><h2>Decision review</h2>{examples}"""
observed=report["selfPlay"]
details=f"<h2>Training update</h2><p>As of {esc(report['updated'])}: {report['batches']:,} batches, {observed['games']:,} self-play games, {observed['decisions']:,} model decisions. Trainer phase: {esc(observed['phase'])}.</p>"
if bench:details+=f"<p>The separate capped DeepSeek series finished {report['paidHistory']['wins']}/{report['paidHistory']['games']} across batch checkpoints.</p>"
if observed["candidateWins"] is not None:
    details+=f"<p>Eight-hour run holdout against the engine: run candidate {observed['candidateWins']}/{observed['holdoutGames']}, starting model {observed['referenceWins']}/{observed['holdoutGames']}.</p>"
details+=f"<p>The branch-trained challenger keeps {fit['parameters']:,} parameters. Size trials used equal four-second fit budgets and whole-deal validation. No new paid games were run.</p>"
page=page.replace("<h2>Decision review</h2>",details+"<h2>Decision review</h2><p>Each replay compares the two actions from the same saved board. Both sides then use the frozen local policy with matched exploration. A clear preference requires a net difference of at least three wins and at least 75% of pairs with different winners favoring the same action.</p>")
(web/"index.html").write_text(page,encoding="utf8")
print(json.dumps(report))
