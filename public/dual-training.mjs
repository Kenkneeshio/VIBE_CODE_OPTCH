const byId = id => document.getElementById(id);
const titles = {duel:"1v1 duel",buddy:"Buddy Battle"};
const colors = {duel:"#84e3bf",buddy:"#f2b58a"};
const empty = "—";
const fmt = (n, digits=0) => Number.isFinite(n) ? n.toLocaleString(undefined,{maximumFractionDigits:digits}) : empty;
const percent = ratio => Number.isFinite(ratio) ? fmt(100*ratio,1)+"%" : empty;
const precision = n => Number.isFinite(n) ? n.toLocaleString(undefined,{maximumSignificantDigits:3}) : empty;
const sensitivity = ratio => Number.isFinite(ratio) ? precision(100*ratio)+"%" : empty;
const stamp = value => {
  if (value == null) return NaN;
  return typeof value === "number" ? (value < 1e12 ? value*1000 : value) : Date.parse(value);
};
const time = t => Number.isFinite(t) ? new Date(t).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}) : empty;
const clock = (ms) => {
  const n = Math.max(0,Math.floor(ms/1000)), h = Math.floor(n/3600), m = Math.floor(n/60)%60;
  return h ? h+"h "+m+"m" : m+"m "+n%60+"s";
};
function el(tag, value, cls) {
  const node=document.createElement(tag);
  if (value != null) node.textContent=value;
  if (cls) node.className=cls;
  return node;
}
function field(key,value) {
  const item=el("div");
  item.append(el("dt",key),el("dd",value));
  return item;
}
const label = s => typeof s === "string" && s.length ? s.replace(/[_-]/g," ").replace(/^./,letter=>letter.toUpperCase()) : "Waiting";
function gateText(gate) {
  if (!(gate?.games>0)) return "Awaiting evaluation";
  const verdict=typeof gate.promoted==="boolean" ? (gate.promoted ? " · Promoted" : " · Champion kept") : "";
  return fmt(gate.wins)+"W · "+fmt(gate.losses)+"L · "+fmt(gate.draws)+"D from "+fmt(gate.games)+" games"+verdict;
}
function laneCard(id,lane={}) {
  const card=el("article",null,"lane");card.dataset.lane=id;
  const header=el("div",null,"lane-heading");
  header.append(el("h2",titles[id]),el("span",label(lane.phase),"phase"));
  const metrics=el("dl",null,"metrics");
  for (const [key,value] of [["Epoch",lane.epoch],["Self-play games",lane.games],["Decisions/s",lane.decisionsPerSecond]])
    metrics.append(field(key,fmt(value,key==="Decisions/s"?1:0)));
  const info=el("dl",null,"detail");
  const firstPod = Number.isInteger(lane.firstPod) ? lane.firstPod+1 : null;
  const pods = !Number.isInteger(lane.podCount) ? empty : fmt(lane.podCount)+" tournament"+(lane.podCount===1?"":"s")+
    (firstPod===null?"":lane.podCount===1?" · Pod "+fmt(firstPod):" · Pods "+fmt(firstPod)+"–"+fmt(firstPod+lane.podCount-1));
  const fit=lane.lastFit??{};
  for (const [key,value] of [
    ["Champion",lane.champion??empty],["Training challenger",lane.learnerVersion??empty],
    ["Learning progress",fmt(lane.learnerSteps)+" optimizer steps · "+fmt(lane.promotions)+" promotions"],
    ["Current batch",pods],["Latest evaluation",gateText(lane.lastGate)],
    ...(lane.lastProposal?[["Frozen challenger",gateText(lane.lastProposal)]]:[]),
    ...(Number.isFinite(fit.validationHistoryTV)||Number.isFinite(fit.validationActionStatusTV)?
      [["Masked inputs","History "+sensitivity(fit.validationHistoryTV)+" · Status "+sensitivity(fit.validationActionStatusTV)],
       ["Policy change",(Number.isFinite(fit.validationApproxKL)?"Approx. KL "+precision(fit.validationApproxKL):"")+
         (Number.isFinite(fit.ablationDecisions)?" · "+fmt(fit.ablationDecisions)+" decisions in mask test":"")]]:[]),
    ["Collection",fmt(lane.decisions)+" decisions · "+fmt(lane.workers)+" workers · "+fmt(lane.inFlight)+" games in flight"],
    ["Adjustment",lane.optimization || "No adjustment recorded"],...(lane.bottleneck?[["Bottleneck",lane.bottleneck]]:[]),
  ]) info.append(field(key,value));
  card.append(header,metrics,info);return card;
}
function resource(name,usage,note) {
  const item=el("div",null,"resource");item.append(el("b",name),el("strong",Number.isFinite(usage)?fmt(usage,1)+"%":empty));
  if (Number.isFinite(usage)) {
    const bar=el("progress");bar.max=100;bar.value=usage;bar.setAttribute("aria-label",name+" usage");item.append(bar);
  }
  if (note) item.append(el("small",note));
  return item;
}
let state, pollError=false;
const running = s => !["idle","finished","completed","complete","stopped","failed","error","paused","cancelled","interrupted"].includes(s);
function renderClock() {
  const s=state??{}, start=stamp(s.startedAt), end=stamp(s.endsAt), sampled=stamp(s.updatedAt);
  const stale=Number.isFinite(sampled) && Date.now()-sampled>90000 && running(s.status);
  const connection=byId("connection");
  connection.dataset.state=pollError || stale || s.error ? "warning" : running(s.status) && state ? "live" : "";
  connection.textContent=pollError ? "Reconnecting" : stale ? "Waiting for a fresh sample" : s.status==="idle" ? "No run started" : state ? label(s.status) : "Connecting";
  const bar=byId("run-progress");
  if (Number.isFinite(start) && Number.isFinite(end) && end>start) {
    const now=running(s.status) && !stale && !pollError ? Date.now() : (Number.isFinite(sampled)?sampled:Date.now());
    const spent=Math.min(end-start,Math.max(0,now-start));
    byId("schedule").textContent="Elapsed "+clock(spent)+" of "+clock(end-start)+" · Scheduled finish "+time(end);
    bar.hidden=false;bar.value=100*spent/(end-start);
  } else {
    byId("schedule").textContent=pollError?"The monitor will retry automatically.":"The first sample appears when the trainer starts.";
    bar.hidden=true;
  }
  byId("sample").textContent=Number.isFinite(sampled)?"Sampled "+new Date(sampled).toLocaleTimeString():"";
}
function plot() {
  if (!state) return;
  const metric=byId("metric").value;
  const lines=Object.entries(titles).map(([id])=>({id,points:(state.lanes[id]?.history??[])
    .filter(p=>Number.isFinite(p.epoch)&&Number.isFinite(p[metric])).map(p=>[p.epoch,p[metric]])}));
  const points=lines.flatMap(l=>l.points), canvas=byId("trend");
  canvas.hidden=!points.length;
  const masked=metric==="validationHistoryTV"||metric==="validationActionStatusTV";
  byId("chart-info").textContent=points.length ? (metric==="winRate" ? "Each point is the challenger’s result on held-out games against its own format champion." : masked ? "Mean change in action probabilities when the indicated inputs are masked, measured by total variation distance." : "Collection throughput per training epoch.") :
    "Waiting for a completed epoch with this metric.";
  if (!points.length) return;
  const width=canvas.clientWidth, height=145, scale=window.devicePixelRatio||1;
  if (!width) return;
  canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
  const ctx=canvas.getContext("2d");ctx.scale(scale,scale);
  const first=Math.min(...points.map(p=>p[0])),last=Math.max(...points.map(p=>p[0]));
  const max=metric==="winRate"?1:Math.max(masked?1e-12:1,...points.map(p=>p[1]));
  const left=masked?78:44,right=width-11,top=10,bottom=height-25;
  const x=v=>first===last?(left+right)/2:left+(v-first)/(last-first)*(right-left),y=v=>bottom-(v/max)*(bottom-top);
  ctx.font="11px system-ui";ctx.lineWidth=1;
  for (const value of [0,max/2,max]) {
    ctx.strokeStyle="#304148";ctx.beginPath();ctx.moveTo(left,y(value));ctx.lineTo(right,y(value));ctx.stroke();
    ctx.textAlign="right";ctx.fillStyle="#adc0bf";ctx.fillText(metric==="winRate"?percent(value):masked?sensitivity(value):fmt(value),left-5,y(value)+4);
  }
  ctx.textAlign="left";ctx.fillText("Epoch "+first,first===last?x(first)-18:left,height-3);
  if (last!==first) {ctx.textAlign="right";ctx.fillText(String(last),right,height-3);}
  for (const {id,points:series} of lines) {
    ctx.strokeStyle=colors[id];ctx.fillStyle=colors[id];ctx.lineWidth=2;ctx.beginPath();
    series.forEach(([e,v],i)=>i?ctx.lineTo(x(e),y(v)):ctx.moveTo(x(e),y(v)));ctx.stroke();
    for (const [e,v] of series) {ctx.beginPath();ctx.arc(x(e),y(v),2.7,0,2*Math.PI);ctx.fill();}
  }
}
function rows() {
  const history=state?.lanes?.[byId("history-lane").value]?.history??[];
  const table=byId("epoch-rows");
  if (!history.length) {const row=el("tr"), cell=el("td","No completed epochs yet.");cell.colSpan=5;row.append(cell);table.replaceChildren(row);return;}
  table.replaceChildren(...history.slice().reverse().map(p=>{
    const row=el("tr");
    const epoch=el("td",fmt(p.epoch));
    if (Number.isFinite(p.podCount)) epoch.append(el("small"," · "+fmt(p.podCount)+(p.podCount===1?" pod":" pods")));
    row.append(epoch);
    for(const text of [fmt(p.games),fmt(p.rate,1),percent(p.winRate),p.promoted===true?"Promoted":p.promoted===false?"Kept champion":empty]) row.append(el("td",text));
    return row;
  }));
}
function checkRow(title,status,detail="") {
  const row=el("div",null,"check-row");row.append(el("strong",title),el("span",status));
  if(detail) row.append(el("small",detail));
  return row;
}
function recordLine(m) {return fmt(m.wins)+"W · "+fmt(m.losses)+"L · "+fmt(m.draws)+"D";}
function showPromotion(promotion,look) {
  const p=promotion??{};
  let eligibility={"running":"Playing confirmation games","checking results":"Verifying confirmation games",
    "deadline":"Confirmation time limit reached","awaiting receipt":"Awaiting confirmation receipt"}[p.status];
  if (typeof p.qualified==="boolean") eligibility=p.qualified?"Qualified":"Did not qualify";
  if (!eligibility) eligibility=look?.metrics?.confirmed===true?"Waiting for confirmation games":
    look?.metrics?.confirmed===false?"180-minute threshold missed":"Awaiting 180-minute check";
  const stats=[];
  if ([p.wins,p.losses,p.draws].every(Number.isFinite)) stats.push(recordLine(p));
  if (Number.isFinite(p.pairs)) stats.push(fmt(p.pairs)+" paired deals");
  if (Number.isFinite(p.pairedOneSidedP)) stats.push("paired one-sided p "+precision(p.pairedOneSidedP));
  if (!stats.length && Number.isFinite(p.finishedGames))
    stats.push(fmt(p.finishedGames)+(Number.isFinite(p.scheduled)?" / "+fmt(p.scheduled):"")+" games");
  const adoption={promoted:"1v1 champion adopted",rejected:"Challenger rejected",superseded:"Incumbent changed · adoption skipped"}[p.adoption?.status];
  byId("promotion-check").replaceChildren(
    checkRow("Confirmation",eligibility,stats.join(" · ")),
    checkRow("Checkpoint adoption",adoption??(p.qualified===true?"Awaiting trainer decision":"No adoption recorded")));
}
function showEvaluations(s) {
  const source=s.evaluations??{}, looks=source.looks??[];
  byId("duel-checks").replaceChildren(...(looks.length ? looks.map(look=>{
    const when=stamp(s.startedAt)+60000*look.minutes;
    const title=fmt(look.minutes)+" min"+(Number.isFinite(when)?" · "+time(when):"");
    const m=look.metrics;
    if (look.status==="complete" && m)
      return checkRow(title,m.confirmed===true?"Challenger gain confirmed":m.confirmed===false?"Challenger gain unconfirmed":"Evaluation complete",
        [recordLine(m),fmt(m.pairs)+" paired deals",Number.isFinite(m.challengerOneSidedP)?"one-sided p "+precision(m.challengerOneSidedP):""].filter(Boolean).join(" · "));
    const progress=Number.isFinite(look.finishedGames)?fmt(look.finishedGames)+(Number.isFinite(look.scheduled)?" / "+fmt(look.scheduled):"")+" games":"";
    const extra=[Number.isFinite(look.epoch)?"Epoch "+fmt(look.epoch):"",progress,
      look.status==="running" && Number.isFinite(look.estimatedRemainingSeconds)?"About "+clock(1000*look.estimatedRemainingSeconds)+" remaining":""].filter(Boolean);
    const status={"awaiting epoch":Date.now()<when?"Scheduled":"Awaiting completed epoch",pinned:"Checkpoint selected",running:"Playing",deadline:"Time limit reached",failed:"Evaluation failed","checking results":"Verifying complete games",complete:"Evaluation complete"};
    return checkRow(title,status[look.status]??"Waiting",extra.join(" · "));
  }):[el("p","Waiting for the duel evaluation schedule.","meta")]));
  showPromotion(source.promotion,looks.find(look=>look.minutes===180));
  const lanes=source.founder?.lanes;
  const finalRows=Object.entries(titles).flatMap(([id,title])=>{
    const row=lanes?.[id];if (!row) return [];
    if(row.status==="identical") return [checkRow(title,"Identical playing policy","0 games played")];
    const m=row.metrics;
    if(!m) return [checkRow(title,"Result pending")];
    const interval=m.score95?.map(percent).join("–");
    return [checkRow(title,recordLine(m)+" · "+fmt(m.pairs)+" paired deals",
      ["Champion score "+percent(m.score),interval?"95% bootstrap interval "+interval:"",Number.isFinite(m.twoSidedP)?"two-sided p "+precision(m.twoSidedP):""].filter(Boolean).join(" · "))];
  });
  byId("founder-checks").replaceChildren(...(finalRows.length?finalRows:[el("p","Results appear after both final checkpoints are frozen and compared with their starting policies.","meta")]));
}
function render() {
  const s=state, hw=s.hardware??{};
  byId("lanes").replaceChildren(...Object.keys(titles).map(id=>laneCard(id,s.lanes?.[id])));
  const vram=hw.vramTotalMiB>0 && Number.isFinite(hw.vramUsedMiB) ? hw.vramUsedMiB/hw.vramTotalMiB*100 : null;
  const gpuDetails=[Number.isFinite(hw.gpuClockMHz)?fmt(hw.gpuClockMHz)+" MHz":"",
    Number.isFinite(hw.gpuWatts)?fmt(hw.gpuWatts,1)+" W"+(Number.isFinite(hw.gpuPowerLimitWatts)?" / "+fmt(hw.gpuPowerLimitWatts,1)+" W limit":""):""].filter(Boolean).join(" · ");
  byId("resources").replaceChildren(resource("CPU",hw.cpuPercent),resource("GPU",hw.gpuPercent,gpuDetails),
    resource("RAM",hw.ramPercent,Number.isFinite(hw.ramAvailableGiB)?fmt(hw.ramAvailableGiB,1)+" GiB available":""),
    resource("VRAM",vram,Number.isFinite(vram)?fmt(hw.vramUsedMiB/1024,1)+" of "+fmt(hw.vramTotalMiB/1024,1)+" GiB":""));
  byId("files").textContent=s.storagePath?"Run storage · "+s.storagePath:"";
  byId("run-id").textContent=s.runId?"Run "+s.runId:"";
  byId("report-error").hidden=!s.error;byId("report-error").textContent=s.error??"";
  renderClock();rows();plot();showEvaluations(s);
}
async function refresh() {
  try {
    const response=await fetch("/api/training/dual-history",{cache:"no-store",signal:AbortSignal.timeout(9000)});
    if(!response.ok) throw Error("Status unavailable");
    const next=await response.json();
    pollError=false;
    if (!state || !next.updatedAt || state.updatedAt!==next.updatedAt || state.runId!==next.runId || state.status!==next.status ||
        JSON.stringify(state.evaluations)!==JSON.stringify(next.evaluations)) {
      state=next;render();
    } else renderClock();
  } catch {pollError=true;renderClock();}
  setTimeout(refresh,document.hidden?15000:4000);
}
byId("metric").addEventListener("change",plot);
byId("history-lane").addEventListener("change",rows);
window.addEventListener("resize",plot);
setInterval(renderClock,1000);
refresh();
