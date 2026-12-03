"""Summarize the three replay-verified arms. Provider receipts share a stable request ID."""
import csv
import gzip
import json
from pathlib import Path
from collections import Counter

root=Path(__file__).resolve().parent
result=[]
calls={}
shadow={}
def read(path):return json.loads(path.read_bytes())
for arm in ("astra","deepseek","direct"):
    folder=root.with_name(root.name+"-"+arm)
    schedule=read(folder/"schedule.json")
    report=read(folder/"results.json")
    assert report["modelSha256"]==schedule["policySha256"]
    other="Astra" if arm=="direct" else "OPAI"
    rival="Astra" if arm=="astra" else "DeepSeek"
    rival_key="astra" if arm=="astra" else "opponent"
    other_key="astra" if arm=="direct" else "opai"
    if (folder/"provider-calls.jsonl").exists():
        for line in (folder/"provider-calls.jsonl").read_bytes().splitlines():
            row=json.loads(line)
            if row.get("costSource")=="provider-billed":calls[row.get("id") or row["hash"]]=row
    for i,g in enumerate(report["games"],1):
        def player(label):return {"Astra AI":"Astra","DeepSeek Flash":"DeepSeek"}.get(label,label)
        sides=g["final"]
        with gzip.open(folder/f"game-{i}.jsonl.gz","rt",encoding="utf-8") as f:
            for line in f:
                row=json.loads(line)
                if "shadow" in row:
                    audit=shadow.setdefault(row["controller"],Counter())
                    audit["decisions"]+=1
                    audit["agreed"]+=int(row["shadow"]["agrees"])
        result.append(dict(game=len(result)+1,matchup=other+" vs "+rival,deal=int(g["seed"].split("-")[-1]),first=player(g["first"]),winner=player(g["winner"]),turn=g["turn"],actions=g["actions"],leftLife=sides[other_key]["life"],rightLife=sides[rival_key]["life"],leftHand=sides[other_key]["hand"],rightHand=sides[rival_key]["hand"]))
assert len(result)==10 and len({r["winner"] for r in result}-{"Astra","DeepSeek","OPAI"})==0
summary={"version":"r018","checkpoint":schedule["policySha256"],"deck":"Karoo OP18-001","games":result,"shadow":shadow,"deepseekUnroundedProviderUSD":sum(c["cost"] for c in calls.values()),"billedDeepSeekRequests":len(calls)}
(root/"summary.json").write_text(json.dumps(summary,indent=2),encoding="utf-8")
with (root/"games.csv").open("w",newline="",encoding="utf-8") as f:
    w=csv.DictWriter(f,fieldnames=list(result[0]));w.writeheader();w.writerows(result)
print(json.dumps(summary,indent=2))
from html import escape
from urllib.parse import urlencode

web=Path("public/benchmark-tables")/root.name
web.mkdir(exist_ok=True,parents=True)
(web/"summary.json").write_bytes((root/"summary.json").read_bytes())
(web/"games.csv").write_bytes((root/"games.csv").read_bytes())
groups=list(dict.fromkeys(g["matchup"] for g in result))
def score(group):
    games=[g for g in result if g["matchup"]==group]
    left,right=group.split(" vs ")
    return f"<li>{escape(left)} <b>{sum(g['winner']==left for g in games)}–{sum(g['winner']==right for g in games)}</b> {escape(right)}</li>"
def tr(g):
    link="/deepseek-benchmark.html?"+urlencode({"cohort":root.name,"watch":g["game"]})
    return "<tr><td><a href='"+escape(link,quote=True)+"'>"+str(g["game"])+"</a></td>"+"".join("<td>"+escape(str(value))+"</td>" for value in [g["matchup"],g["first"],g["winner"],g["turn"],g["actions"],f"{g['leftLife']}–{g['rightLife']}",f"{g['leftHand']}–{g['rightHand']}"])+"</tr>"
page="""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Round 18 · Results</title><style>body{margin:2rem auto;padding:0 1rem;max-width:980px;background:#101d26;color:#e5f3f0;font:16px/1.55 system-ui}h1{font:2.2rem Georgia}a,b{color:#8be2ca}li{margin:.3rem 0}section{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:.45rem;border-bottom:1px solid #38525e;text-align:left;white-space:nowrap}</style></head><body><h1>Round 18 · Karoo mirror results</h1><p>10 replay-verified 1v1 games. Each deal was played with the seats swapped and identical starting deck order.</p><ul>"""+''.join(map(score,groups))+"""</ul><p>Select a game number to view its replay. Life and hand totals follow the player order in the matchup column.</p><section><table><thead><tr><th>Game</th><th>Matchup</th><th>First</th><th>Winner</th><th>Turn</th><th>Actions</th><th>Final Life</th><th>Final hand</th></tr></thead><tbody>"""+''.join(map(tr,result))+"""</tbody></table></section><p><a href="./games.csv">Download games (CSV)</a> · <a href="./summary.json">Summary and billing receipts total (JSON)</a></p></body></html>"""
(web/"results.html").write_text(page,encoding="utf-8")
