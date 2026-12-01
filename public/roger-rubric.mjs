const el=id=>document.getElementById(id);
function row(table,values){
  const tr=document.createElement("tr");
  for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}
  el(table).append(tr);
}
const score=n=>n==null?"—":n.toFixed(1);
try{
  const response=await fetch("/roger-rubric.json",{cache:"no-cache"});
  if(!response.ok)throw Error("Training history unavailable.");
  const {categories,latest,rounds,contextOnly,criteria,astraEvidence}=await response.json();
  el("status").textContent=latest.version+" · "+rounds.length+" completed games";
  for(const [id,[,label]] of Object.entries(categories)){
    const data=latest.evidence[id],astra=astraEvidence[id];
    const hits=v=>v?(v.count-v.misses)+" / "+v.count:"—";
    row("categories",[label,contextOnly.includes(id)?"Context":latest.weights[id].toFixed(2),hits(data),hits(astra),criteria[id]??"No opportunity observed in this series."]);
  }
  for(const r of rounds)row("rounds",[r.round,score(r.frozen.OPAI),score(r.adaptive.OPAI),score(r.frozen.Astra),r.nextRubric,r.nextEngine]);
}catch(error){el("status").textContent=error.message;}
