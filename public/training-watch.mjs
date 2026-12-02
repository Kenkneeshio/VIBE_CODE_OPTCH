import {createMoveFeedback} from "/benchmark-tables/move-assets/move-feedback.mjs";
import {commandCue, observationCues} from "/benchmark-tables/move-assets/move-cues.mjs";
const el=id=>document.getElementById(id);
const feedback=createMoveFeedback(el("move-feedback"),el("move-sound"),el("move-volume"));
const num=n=>(n??0).toLocaleString();
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const phases={collect:"Self-play",fit:"Learning",audit:"Replay audit",finished:"Finished",failed:"Stopped on error",corpus:"Loading games",value:"Fitting evaluator"};
let state,deal,pending,index=0,playing=!matchMedia("(prefers-reduced-motion: reduce)").matches,timer,selected,followNewest=true;
let frameVersion;
function card(c,f,leader,animate){
  const div=node("div",undefined,"card"+(leader?" leader":"")+(c.rested?" rested":"")+([f.source,f.target].includes(c.id)?" focus":""));
  div.dataset.cueUnit=c.id;
  if(leader)div.dataset.cueZone="leader";
  if(animate&&f.type==="DECLARE_ATTACK"&&c.id===f.source)div.classList.add("attack");
  if(animate&&f.type==="DECLARE_ATTACK"&&c.id===f.target)div.classList.add("defend");
  div.title=c.name+" · "+c.power+" power"+(c.rested?" · rested":"");const img=node("img");img.alt=c.name;img.src="/thumbnails/"+encodeURIComponent(c.code)+".webp";
  div.append(img,node("small",c.power?num(c.power):c.name));return div;
}
function seat(id,p,f,animate){
  const box=el(id),heading=node("div",undefined,"seat-head"),name=node("div");
  box.dataset.cueSeat=id;
  name.append(node("div",id.toUpperCase()+(f.actor===id?" · ACTING":""),"side"),node("h3",p.leader.name));heading.append(name,node("b",p.life+" Life"));
  heading.lastChild.dataset.cueZone="life";
  const field=node("div",undefined,"field");field.dataset.cueZone="characters";
  field.append(card(p.leader,f,true,animate),...p.board.map(c=>card(c,f,false,animate)));
  if(p.stage){const stageCard=card(p.stage,f,false,animate);stageCard.dataset.cueZone="stage";field.append(stageCard);}
  const previous=deal.frames[index-1]?.sides[id==="p1"?0:1];
  if(animate && previous && previous.life>p.life)heading.lastChild.classList.add("life-loss");
  const chips=node("div",undefined,"chips");
  for(const [k,v] of [["DON!!",p.don+" up"],["Hand",p.hand],["Deck",p.draw],["Trash",p.trash]]){
    const tag=node("span",k+" ");tag.dataset.cueZone=k==="DON!!"?"cost":k.toLowerCase();tag.append(node("b",String(v)));chips.append(tag);
  }box.replaceChildren(heading,field,chips);
}
function snapshot(frame) {
  const unit=card=>card && ({...card, instanceId:card.id, cardNumber:card.code});
  const sides=frame.sides.map(side=>({
    ...side,leader:unit(side.leader),stage:unit(side.stage),board:side.board.map(unit),
    lifeCount:side.life, handCount:side.hand, deckCount:side.draw, activeDon:side.don,
    trashCount:side.trash,total:side.don+side.restedDon+side.leader.don+side.board.reduce((sum,c)=>sum+(c.don??0),0)
  }));
  return {activePlayer:"p1", self:sides[0],opponent:sides[1],phase:frame.phase,winner:frame.winner};
}
function show(forward=false){
  if(!deal?.frames.length)return;
  const f=deal.frames[index];
  const animate=forward && !document.hidden && !document.querySelector(".opai-spectator[open]");
  seat("p1",f.sides[0],f,animate);seat("p2",f.sides[1],f,animate);
  if(animate && index>0){
    const cue=commandCue({type:f.type},{actor:f.actor,phase:f.phase});
    feedback.enqueue([{...cue,sourceId:f.source,targetId:f.target,detail:f.text},...observationCues(snapshot(deal.frames[index-1]),snapshot(f))]);
  }
  el("turn").textContent="Turn "+f.turn+" · "+String(f.phase).replaceAll("_"," ");
  el("play").textContent=f.winner?f.sides[f.winner==="p1"?0:1].leader.name+" wins the match":f.text;
  const action=el("play").parentNode;action.classList.remove("flash");if(animate)requestAnimationFrame(()=>action.classList.add("flash"));
  el("round").textContent="Self-play replay · Round "+deal.group.split("/").at(-2);
  el("match").textContent=f.sides[0].leader.name+" vs "+f.sides[1].leader.name;
  el("position").max=deal.frames.length-1;el("position").value=index;el("positionText").textContent="Move "+(index+1)+" / "+deal.frames.length;
  el("back").disabled=!index;el("next").disabled=index+1>=deal.frames.length;el("pause").textContent=playing?"Pause":"Play";
  el("latest").disabled=!pending;
}
function choose(d){feedback.clear();deal=d;pending=null;index=0;show();tick();}
function tick(){
  clearTimeout(timer);if(!playing||!deal)return;
  timer=setTimeout(()=>{
    if(index+1<deal.frames.length){
      index++;show(true);
    }else if(pending){choose(pending);return;}
    else if(deal.frames[index].winner){playing=false;}
    if(!playing)show();tick();
  },Number(el("speed").value));
}
function step(n,forward=false){playing=false;clearTimeout(timer);feedback.clear();index=Math.min(deal.frames.length-1,Math.max(0,n));show(forward);}
el("pause").onclick=()=>{if(!deal)return;feedback.clear();if(!playing&&index===deal.frames.length-1&&deal.frames[index].winner)index=0;playing=!playing;show();tick();};
el("back").onclick=()=>deal&&step(index-1);el("next").onclick=()=>deal&&step(index+1,true);
el("position").oninput=e=>deal&&step(+e.target.value);el("speed").onchange=tick;el("latest").onclick=()=>pending&&choose(pending);
function metric(name,value){const d=node("div",undefined,"metric");d.append(node("label",name),node("strong",value));return d;}
function stat(title,value,note){
  const row=node("div",undefined,"stat-row"),label=node("div",title);
  if(note)label.append(node("small",note));
  row.append(label,node("b",value));return row;
}
const bytes=n=>{
  if(!Number.isFinite(n))return "—";
  const i=n?Math.min(4,Math.floor(Math.log(n)/Math.log(1024))):0;
  return (n/1024**i).toFixed(i?1:0)+" "+["B","KiB","MiB","GiB","TiB"][i];
};
const result=(wins,games)=>games?num(wins)+" / "+num(games)+" · "+(100*wins/games).toFixed(1)+"%":"Awaiting games";
const stages=[
  ["Deck pool","Disk supplies validated decks and starting weights."],["Self-play","CPU workers resolve the rules. CPU or CUDA scores legal actions."],
  ["Replay audit","Recorded commands are replayed and checked against the captured state."],["GPU fit","PyTorch updates a candidate using training groups and checks separate validation groups."],
  ["Engine test","The frozen candidate faces the programmed engine on seat-swapped deals."],["Checkpoint","Disk stores weights, match records and the evaluation report."]];
let previewStage=null,flowTimer,rankingKey="";
function drawFlow(){
  if(!state)return;
  const live=({starting:0,corpus:0,value:0,collect:1,audit:2,fit:3,finished:5,failed:null})[state.phase];
  const i=previewStage??(live===undefined?4:live);
  el("flow").classList.toggle("is-moving",previewStage!==null||!["finished","failed"].includes(state.phase));
  el("flow").replaceChildren(...stages.map(([label],j)=>node("li",label,i===j?"current":"")));
  el("flow-detail").textContent=(previewStage!==null?"Flow preview · ":state.phase==="finished"?"Run complete · ":"")+ (stages[i]?.[1]??"Training stopped.");
  el("animate-flow").textContent=previewStage===null?"Preview flow":"Stop preview";
}
el("animate-flow").onclick=()=>{
  clearInterval(flowTimer);
  if(previewStage!==null){previewStage=null;drawFlow();return;}
  previewStage=0;drawFlow();flowTimer=setInterval(()=>{
    previewStage++;if(previewStage>=stages.length){previewStage=null;clearInterval(flowTimer);}drawFlow();
  },1300);
};
function renderEvidence(s){
  drawFlow();
  const storage=s.storage,info=s.modelInfo,sel=info?.selected;
  if(storage){
    el("disk-values").textContent=storage.volume+" · "+bytes(storage.used)+" used / "+bytes(storage.total)+" · "+bytes(storage.free)+" free";
    el("disk-path").textContent=storage.path+" · "+bytes(storage.runBytes)+" in this run · "+bytes(storage.rollouts)+" decision data · "+bytes(storage.checkpoints)+" weights · "+bytes(storage.other)+" other files.";
  }
  if(sel){
    const version=sel.sha.slice(0,12);
    el("model-spec").replaceChildren(stat(sel.name+" · "+info.checkpoint,num(sel.parameters)+" parameters",sel.encoder+" · "+version),
      stat("Network layers",sel.widths.join(" → "),"Inputs → hidden layers → legal-action score"),
      stat("Checkpoint on disk",bytes(sel.fileBytes),sel.path),
      stat("Released Roger model",num(info.released.parameters)+" parameters",info.released.sha.slice(0,12)+" · "+bytes(info.released.fileBytes)+" compressed"));
    el("runtime-spec").textContent="Play locally with Node.js 24+, CPU, card catalog and checkpoint. The browser connects to the host. Training here uses Python, PyTorch CUDA and an RTX 3090 with 24 GiB.";
    if(info.cpuProfile){
      const p=info.cpuProfile;
      el("runtime-spec").textContent+=" Measured on "+p.cpu.trim()+" · "+num(p.scoredMenus)+" scored menus · "+p.medianMs+" ms median / "+p.p95Ms+" ms p95 · "+bytes(p.processPeakRssBytes)+" peak for the complete Node benchmark process.";
    }
  }
  const n=s.holdoutGames,h=s.legacyAstra;
  const medium=s.comparison?.astraMedium;
  const checks=s.astraChecks?.run===s.storage?.path?.replaceAll("\\","/").split("/").at(-1)?s.astraChecks:null;
  const selectedLive=(checks?.games??[]).filter(g=>g.state==="verified" && g.sha===sel?.sha);
  const mediumGames=(medium?.games??0)+selectedLive.length;
  const mediumWins=(medium?.wins??0)+selectedLive.filter(g=>g.winner==="OPAI").length;
  const bench=[stat("vs localopaienginev0",result(s.candidateWins,n),"Selected checkpoint · held-out deals · search level 0"),
    stat("Starting model vs engine",result(s.referenceWins,n),"Same decks, deals and seat swaps"),
    stat("vs Astra 6.2 Low","Untested","Selected neural checkpoint · no recorded head-to-head in this run"),
    stat("vs Astra 6.2 Medium",mediumGames?result(mediumWins,mediumGames):"Untested","Verified live mirrors with these exact weights")];
  if(h)bench.push(stat("Earlier programmed OPAI vs Astra",result(h.wins,h.games),"Archived mirror series · programmed OPAI wins"));
  if(s.replayLessons){
    const {before,after}=s.replayLessons;
    const final=s.comparison?.replayFinal;
    const percent=model=>(100*model.gameWeightedAccuracy).toFixed(1)+"%";
    bench.push(stat("Agreement with Astra’s recorded moves",[before,after,...(final?[final]:[])].map(percent).join(" → "),
      after.heldGames+" held-out games weighted equally · starting model → replay-trained"+(final?" → final model":"")));
    bench.push(stat("Engine development games",s.initialDevWins+" → "+s.replayLessons.developmentWins+" / 96",
      "Starting model → replay-trained model, before self-play"));
    const proxy=s.comparison?.offlineOpponent;
    if(proxy)bench.push(stat("Archived deals vs imitation opponent",result(proxy.wins,proxy.games.length),
      "Final model · frozen local opponent takes over at the first changed move"));
    bench.push(stat("Live Astra win-rate goals","25% → 50%","Each milestone requires fresh games against Astra Medium."));
  }
  if(checks){
    const finished=checks.games.filter(g=>g.state==="verified");
    const next=checks.games.find(g=>g.state==="scheduled");
    const nextTime=next?new Date(next.due*1000).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}):null;
    bench.push(stat("Live Astra Medium checks",finished.length?result(finished.filter(g=>g.winner==="OPAI").length,finished.length):"In progress",
      "One mirror every 15 minutes · best development checkpoint frozen at each start"+(nextTime?" · Next game "+nextTime:"")));
    for(const g of checks.games.filter(g=>g.state!=="scheduled")){
      const detail=g.state==="verified"?g.winner+" won · "+g.actions+" actions":g.state==="playing"?"Turn "+(g.turn??1):g.state;
      const note=[g.checkpoint,g.first?g.first+" went first":null,g.reason].filter(Boolean).join(" · ");
      bench.push(stat("Game "+g.slot+(g.deck?" · "+g.deck:""),detail,note));
    }
  }
  el("benchmarks").replaceChildren(...bench);
  const c=s.comparison;
  el("benchmark-note").textContent=c?.interval?"95% deal-bootstrap interval "+c.interval.map(x=>(100*x).toFixed(1)+"%").join("–")+" · Paired improvement p = "+c.pairedP.toFixed(3)+(c.promotion?" · Promoted":" · Promotion threshold not reached"):
    "Engine holdout results appear after checkpoint selection.";
  const rows=s.rounds,kept=rows.filter(x=>x.epoch>0),lastKept=kept.at(-1)?.round??0;
  el("training-story").textContent="Round "+rows.length+" · "+kept.length+" accepted updates · "+(rows.length-lastKept)+" consecutive rounds with unchanged weights.";
  if(s.wholeTournamentBatches){
    const b=rows.at(-1)?.optimizerBatch;
    el("training-story").textContent+=" Each optimizer step uses one entire "+(b?b.gamesPerStep+"-game ":"")+"tournament.";
  }
  el("recovery").textContent=s.stopReason??(s.trainingPlan?s.trainingPlan.name+" · "+s.trainingPlan.roundsSinceDevPeak+" rounds since the development peak":s.phase==="finished"?"Finished on the original time budget.":"Collecting initial evidence.");
  const ranks=s.rankings;
  if(!ranks)return;
  el("rank-games").textContent=num(ranks.games)+" completed games";
  const key=JSON.stringify(ranks);if(key===rankingKey)return;rankingKey=key;
  const definitions=[["leaders","Leaders","Win rate with this Leader in a seat."],["cards","Non-leader cards","Win rate when played from hand or used as a counter."],["combos","Same-turn combos","Two distinct cards played from hand by one seat in the same turn."]];
  el("leaderboards").replaceChildren(...definitions.map(([id,title,desc])=>{
    const panel=node("article",undefined,"rank-card");panel.append(node("h3",title),node("p",desc));
    ranks[id].forEach((row,i)=>{
      const div=node("div",undefined,"rank-row"),names=node("div",row.names.join(" + ")),score=node("b",(100*row.wins/row.games).toFixed(1)+"%");
      names.append(node("small",row.codes.join(" + ")));score.append(node("small",num(row.wins)+" / "+num(row.games)));
      div.append(node("span",String(i+1)),names,score);panel.append(div);
    });
    if(!ranks[id].length)panel.append(node("p","Waiting for entries with 20 appearances."));
    return panel;
  }));
}
function render(){
  const s=state,r=s.rounds,last=r.at(-1),sec=Math.max(0,Math.min(s.trainingSeconds,(s.trainingStopped??s.updated)-s.started-(s.downtimeSeconds??0)));
  el("clock").textContent=(sec/60).toFixed(1)+" / "+(s.trainingSeconds/60)+" min";
  el("progress").style.width=(100*sec/s.trainingSeconds)+"%";el("live").textContent=s.phase==="finished"?"Run complete":s.phase==="failed"?"Run stopped":"● Local run";
  el("phase").textContent=phases[s.phase]??"Engine test";
  const batch=r.slice(-5),rate=batch.length?3600*batch.reduce((n,x)=>n+x.games,0)/batch.reduce((n,x)=>n+x.seconds,0):0;
  renderEvidence(s);
  el("metrics").replaceChildren(metric("Completed games",num(s.games)),metric("Decisions recorded",num(s.decisions)),
    metric("Distinct decks",num(s.distinctDecks)+" / "+num(s.poolSize)),metric("Recent games/hour",num(Math.round(rate))),
    ...(s.cardCoverage?[metric("Cards in completed decks",num(s.cardCoverage.inCompletedDecks)+" / "+num(s.cardCoverage.catalog))]:[]));
  el("workers").textContent=(s.sample?.control?.workers??0)+" worker permits";
  const gpuWindow=s.gpuWindow??{},series=gpuWindow.history??[],graph=el("gpu-trend"),gw=graph.clientWidth;
  graph.width=Math.max(1,gw);graph.height=56;
  const pen=graph.getContext("2d");pen.strokeStyle="#334658";pen.strokeRect(.5,.5,gw-1,55);
  pen.strokeStyle="#ffbd84";pen.lineWidth=2;pen.beginPath();series.forEach((v,i)=>{const x=2+i*(gw-4)/Math.max(1,series.length-1),y=53-v*.5;if(i)pen.lineTo(x,y);else pen.moveTo(x,y);});pen.stroke();
  const dat=s.sample,ago=Math.max(0,Math.floor(Date.now()/1000-(dat?.at??0)));
  el("gpu-stats").textContent=(s.phase==="finished"?"Final sample":ago>12?"Stale sample · "+ago+"s old":"NVIDIA sample · "+ago+"s ago")+" · "+
    (dat?.gpu??"—")+"% instantaneous · "+(gpuWindow.average??"—")+"% mean · "+(gpuWindow.peak??"—")+"% peak · "+((dat?.vramMiB??0)/1024).toFixed(1)+" GiB board memory · "+
    num(r.reduce((n,x)=>n+(x.gpuMenus??0),0))+" decisions scored on CUDA";
  const dev=s.device??{},capacity=dev.vramTotalMiB,vr=capacity?dat?.vramMiB*100/capacity:null;
  const averages={cpu:dev.cpuMean,ram:dev.ramMean,gpu:gpuWindow.average,vram:capacity?dev.vramMiBMean*100/capacity:null};
  el("resources").replaceChildren(...["cpu","gpu","ram","vram"].map(k=>{const d=node("div",undefined,"hardware"),bar=node("div"),fill=node("i");const v=k==="vram"?vr:s.sample?.[k],avg=averages[k];
    fill.style.width=(v??0)+"%";bar.append(fill);d.append(node("label",k.toUpperCase()),bar,node("b",v==null?"—":Math.round(v)+"%"),node("span",avg==null?"":Math.round(avg)+"% avg"));return d;}));
  const gib=v=>v==null?"—":(v/1024).toFixed(1);
  el("clocks").textContent="GPU core "+num(dev.gpuClockMHz)+" MHz · Memory clock "+num(dev.memoryClockMHz)+" MHz · VRAM "+gib(dat?.vramMiB)+" / "+gib(capacity)+" GiB · System RAM "+gib(dev.ramUsedMiB)+" / "+gib(dev.ramTotalMiB)+" GiB · Target "+(s.targets?.gpu??95)+"%";
  if(followNewest)selected=last?.round;
  if(el("checkpoint").options.length!==r.length)el("checkpoint").replaceChildren(...r.slice().reverse().map(x=>new Option("Round "+x.round,x.round)));
  if(selected)el("checkpoint").value=selected;
  chart();el("sync").textContent="Updated "+new Date(s.updated*1000).toLocaleTimeString()+" · Actual game actions, slowed for playback. Step or scrub to inspect every move.";
  if(s.phase==="finished")el("final").textContent="Independent engine test · Candidate "+s.candidateWins+"/"+s.holdoutGames+" · Starting model "+s.referenceWins+"/"+s.holdoutGames;
}
function chart(){
  if(!state)return;const canvas=el("chart"),ctx=canvas.getContext("2d"),w=canvas.clientWidth,h=105,scale=devicePixelRatio||1;
  canvas.width=Math.round(w*scale);canvas.height=h*scale;ctx.scale(scale,scale);
  const key=el("metric").value,points=state.rounds.filter(x=>key!=="dev"||x.devWins!=null);
  const val=r=>key==="dev"?r.devWins:key==="rate"?3600*r.games/r.seconds:r.gain;
  const ys=points.map(val);if(key==="dev")ys.push(state.initialDevWins??48);
  const lo=Math.min(...ys),hi=Math.max(...ys),x=i=>36+i*(w-50)/Math.max(1,points.length-1),y=v=>84-62*(v-lo)/(hi-lo||1);
  if(points.length){const fmt=v=>key==="loss"?v.toFixed(3):Math.round(v).toLocaleString();
    ctx.font="11px system-ui";ctx.fillStyle="#adbdcb";ctx.fillText(fmt(hi),0,22);ctx.fillText(fmt(lo),0,85);
    ctx.strokeStyle="#334554";ctx.beginPath();ctx.moveTo(36,85);ctx.lineTo(w-10,85);ctx.stroke();
    ctx.strokeStyle="#7ce8c0";ctx.lineWidth=2;ctx.beginPath();points.forEach((r,i)=>i?ctx.lineTo(x(i),y(val(r))):ctx.moveTo(x(i),y(val(r))));ctx.stroke();
    points.forEach((r,i)=>{ctx.fillStyle=r.round===Number(selected)?"#ffbe8e":"#7ce8c0";ctx.beginPath();ctx.arc(x(i),y(val(r)),r.round===Number(selected)?4:2,0,Math.PI*2);ctx.fill();});
    canvas.onclick=e=>{const i=Math.max(0,Math.min(points.length-1,Math.round((e.offsetX-36)/(w-50)*(points.length-1))));selected=points[i].round;followNewest=false;render();};
  }
  const row=state.rounds.find(x=>x.round===Number(selected));
  el("details").textContent=row?num(row.decisions)+" decisions · "+row.trainDeals+" training deals / "+row.validationDeals+" validation deals · "+
    (row.epoch?"Kept epoch "+row.epoch+" of "+row.epochs:"Kept previous weights")+" · "+(row.guard?.reason??"Completed fit")+
    (row.devWins!=null?" · Won "+row.devWins+"/96 against the engine":""):"First checkpoint pending.";
}
el("metric").onchange=chart;el("checkpoint").onchange=e=>{selected=Number(e.target.value);followNewest=false;chart();};window.addEventListener("resize",chart);
async function update(){
  try{
    const res=await fetch("/training-watch-data.json",{cache:"no-store"});if(!res.ok)throw Error();state=await res.json();
    render();
    if(state.featuredVersion && state.featuredVersion===frameVersion)return;
    const resp=await fetch("/training-featured.json",{cache:"no-cache"});if(resp.ok){const d=await resp.json();frameVersion=state.featuredVersion;
      if(!deal)choose(d);else if(d.group===deal.group){if(deal.frames.length!==d.frames.length){deal=d;show();}}
      else{pending=d;el("latest").disabled=false;}
    }
  }catch{el("live").textContent="Reconnecting";}finally{setTimeout(update,2200);}
}update();
let followEvent=true,eventIndex,eventFile,currentPod,replayURL,eventKey;
async function loadField(){
  const field=el("event-round"),pods=el("event-pod");
  const index=await fetch("/training-tournament-index.json",{cache:"no-store"}).then(r=>r.json());
  if(!index.rounds.length)return;
  if(index.run!==eventIndex?.run||field.options.length!==index.rounds.length){
    const previous=field.value;field.replaceChildren(...index.rounds.slice().reverse().map(r=>new Option("Round "+Number(r.slice(1)),r)));
    if(!followEvent&&index.rounds.includes(previous))field.value=previous;
  }
  eventIndex=index;
  if(followEvent)field.value=index.rounds.at(-1);
  const base="/training-tournaments/"+encodeURIComponent(index.run)+"/";
  const response=await fetch(base+field.value+".json",{cache:"no-cache"});if(!response.ok)return;
  eventFile=await response.json();
  if(pods.options.length!==eventFile.pods.length)pods.replaceChildren(...eventFile.pods.map((p,i)=>new Option("Pod "+p.pod,i)));
  currentPod=eventFile.pods[Number(pods.value)||0];if(!currentPod)return;
  const games=currentPod.entrants.reduce((n,e)=>n+e.wins+e.losses,0)/2,total=currentPod.entrants.reduce((n,e)=>n+e.games.length,0)/2;
  el("event-state").textContent=games===total?"Final standings":"Playing";
  el("field-note").textContent=currentPod.entrants.length+" entrants · "+games+" / "+total+" games complete · W win, L loss, · pending";
  const key=index.run+field.value+currentPod.pod+JSON.stringify(currentPod.entrants.map(e=>e.games.map(g=>g.won)));
  if(key!==eventKey){
    eventKey=key;el("entrants").replaceChildren(...currentPod.entrants.map(e=>{
      const box=node("div",undefined,"entrant"),img=node("img");img.alt=e.leader;img.src="/thumbnails/"+encodeURIComponent(e.code)+".webp";
      const body=node("div"),head=node("header");head.append(node("strong",e.rank+". "+e.leader+" AI #"+(e.seat+1)),node("b",e.wins+"–"+e.losses,"record"));
      const results=node("div",undefined,"results");let series,stage;
      for(const g of e.games){
        if(stage!==g.stage){series=node("div",undefined,"series");results.append(series);stage=g.stage;}
        const b=node("button",g.won===null?"·":g.won?"W":"L",g.won===null?"":g.won?"won":"lost");
        const text=e.leader+" vs "+g.opponent+" · "+(g.meeting===1?"Opening game":"Rematch "+(g.meeting-1))+" · "+(g.won===null?"Pending":g.won?"Win":"Loss");
        b.title=text;b.setAttribute("aria-label",text);b.onclick=()=>el("round-detail").textContent=text;series.append(b);
      }
      body.append(head,results);box.append(img,body);return box;
    }));
  }
  replayURL=currentPod.replay?base+currentPod.replay:null;el("event-replay").disabled=!replayURL;
}
let fieldRequest=false;
async function refreshField(){if(fieldRequest)return;fieldRequest=true;try{await loadField();}catch{el("event-state").textContent="Waiting for scores";}finally{fieldRequest=false;}}
el("event-round").onchange=el("event-pod").onchange=()=>{followEvent=false;refreshField();};
el("follow").onclick=()=>{followEvent=true;refreshField();};
el("event-replay").onclick=async()=>{if(!replayURL)return;const resp=await fetch(replayURL);if(resp.ok){choose(await resp.json());el("stage").scrollIntoView({block:"center"});}};
refreshField();setInterval(refreshField,5000);

// The latest automatic exam has a run-specific URL.
async function challengerStatus(){
  try{
    const response=await fetch("/benchmark-tables/karoo-counterfactual/workflow.json",{cache:"no-store"});
    if(!response.ok)return;
    const info=await response.json(),link=document.getElementById("challenger-report");
    if(info.status==="verified" && info.report.startsWith("/benchmark-tables/")){
      link.href=info.report;link.textContent="Latest Karoo challenger exam";
    }else if(info.status==="running")link.textContent="Karoo challenger exam · "+info.stage;
  }catch{}finally{setTimeout(challengerStatus,15000);}
}
challengerStatus();
