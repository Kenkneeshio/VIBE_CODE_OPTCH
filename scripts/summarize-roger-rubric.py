import json,statistics as st,pathlib,random
from collections import defaultdict
root=pathlib.Path("data/training")
load=lambda p: json.loads(p.read_text(encoding="utf-8"))
by=defaultdict(list); counts=defaultdict(int)
for i in range(1,11):
 rows=load(root/f"roger-adaptive-{i:02d}/rubric.json")
 for actor in ["Astra","OPAI"]:
  for phase in ["opening","development","closing"]:
   values=[r["score"] for r in rows if r["actor"]==actor and r["phase"]==phase and r["score"] is not None]
   if values:by[actor,phase].append(st.mean(values));counts[actor,phase]+=len(values)
phases=["opening","development","closing"]
report={a:{p:{"score":round(st.mean(by[a,p]),2),"decisions":counts[a,p],"games":len(by[a,p])} for p in phases} for a in ["OPAI","Astra"]}
for a in report:report[a]["balancedScore"]=round(st.mean(report[a][p]["score"] for p in phases),2)
samples=sum((load(pathlib.Path(f".cache/strength-heldout-{i}.json")) for i in range(4)),[])
byseed=defaultdict(lambda:defaultdict(list))
for r in samples:byseed[r["seed"]][r["phase"]].append(r["combined"]-r["base"])
diff=[st.mean(st.mean(v) for v in d.values()) for d in byseed.values()]
rng=random.Random(1567);boot=sorted(st.mean(rng.choices(diff,k=len(diff))) for _ in range(5000))
report["holdout"]={"positions":len(samples),"seeds":len(diff),"actionChanges":sum(x["changed"] for x in samples),"deltaBoardUtility":st.mean(diff),"seedBootstrap95":[boot[124],boot[4874]],"perPhase":{p:st.mean(st.mean(d[p]) for d in byseed.values() if p in d) for p in phases}}
(root/"roger-adaptive-rubric-summary.json").write_text(json.dumps(report,indent=2))
(root/"roger-heldout-rubric.json").write_text(json.dumps(samples,separators=(",",":")))
print(json.dumps(report,indent=1))
