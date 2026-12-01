import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {createHash,randomUUID} from "node:crypto";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {profileFor} from "../opai-open-hand.mjs";
import {categories,baseWeights,inspectOpportunity,contextOnly} from "../opai-deck-rubric.mjs";

const read=file=>JSON.parse(readFileSync(file));
const root="data/training";
const folder=round=>root+"/roger-adaptive-"+String(round).padStart(2,"0");
const id=round=>"RogerRubric-v2."+round;
const save=(path,value)=>{
  const temp=path+"."+randomUUID()+".tmp";
  writeFileSync(temp,JSON.stringify(value,null,2)+"\n");
  renameSync(temp,path);
};
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const cardIds=new Set(Object.keys(cards));
const phase=t=>t<=2?"opening":t<=4?"development":"closing";
function score(events,weights,actor){
  const result={};
  for(const part of ["opening","development","closing"]){
    const stats={};
    for(const e of events.filter(e=>e.actor===actor && e.phase===part)){
      const v=stats[e.id]??={count:0,earned:0};v.count++;v.earned+=e.quality;
    }
    const present=Object.keys(stats).filter(key=>!contextOnly.has(key));
    const weight=present.reduce((sum,k)=>sum+weights[k],0);
    result[part]={score:weight?100*present.reduce((sum,k)=>sum+weights[k]*stats[k].earned/stats[k].count,0)/weight:null,stats};
  }
  const phases=Object.values(result).map(r=>r.score);
  return {...result,overall:phases.every(s=>s!==null)?phases.reduce((a,b)=>a+b,0)/3:null};
}
// Bounded, progressively shrunk coaching emphasis. The frozen scale remains comparable.
export function nextWeights(evidence){
  const raw={};
  for(const [key,base] of Object.entries(baseWeights)){
    const v=evidence[key]??{count:0,misses:0};
    raw[key]=contextOnly.has(key)?0:base*(1+0.25*v.misses/(8+v.count));
  }
  const total=Object.values(raw).reduce((a,b)=>a+b,0),baseTotal=Object.entries(baseWeights).reduce((sum,[id,w])=>sum+(contextOnly.has(id)?0:w),0);
  return Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v*baseTotal/total]));
}
export function updateRoundRubric(round,publish=true){
  const dir=folder(round),schedule=read(dir+"/schedule.json"),analysis=read(dir+"/analysis.json");
  const raw=gunzipSync(readFileSync(dir+"/actions.jsonl.gz")),digest=createHash("sha256").update(raw).digest("hex");
  const prior=round===1?{version:id(0),weights:baseWeights,evidence:{}}:read(folder(round-1)+"/deck-rubric.json").next;
  const list=catalogDeck(readDeck(schedule.decks[0].text,cards,prints,cardIds));
  const deckProfile={...profileFor(list,cards),catalog:cards};
  const game=schedule.games[0],match=createCatalogMatch(list,list,game.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  const events=[];
  for(const row of raw.toString().trim().split("\n").map(JSON.parse)){
    const v=match.observe();
    if(v.revision!==row.revision || v.activePlayer!==row.seat)throw Error("Replay mismatch");
    const found=inspectOpportunity(v,row.command,match.snapshot().state,deckProfile);
    for(const item of found)events.push({...item,turn:v.turn,phase:phase(v.turn),revision:v.revision,actor:row.seat===game.astraSeat?"Astra":"OPAI"});
    match.command(row.revision,row.command);
  }
  if(!match.observe().winner || analysis.version!==schedule.version)throw Error("Rubric requires a complete matching engine replay.");
  const evidence=structuredClone(prior.evidence);
  for(const e of events.filter(x=>x.actor==="OPAI")){
    const v=evidence[e.id]??={count:0,misses:0};v.count++;v.misses+=1-e.quality;
  }
  const next={version:id(round),engine:analysis.nextVersion,weights:nextWeights(evidence),evidence};
  const reports=weights=>Object.fromEntries(["Astra","OPAI"].map(actor=>[actor,score(events,weights,actor)]));
  const record={round,actionSha256:digest,leader:list.leader,engine:analysis.version,gradedWith:prior.version,
    goals:deckProfile.goals,frozen:reports(baseWeights),adaptive:reports(prior.weights),events,next};
  save(dir+"/deck-rubric.json",record);
  if(publish)writeIndex(round);
  return record;
}
function writeIndex(round){
  const reports=Array.from({length:round},(_,i)=>read(folder(i+1)+"/deck-rubric.json"));
  const index={categories,baseWeights,contextOnly:[...contextOnly],rounds:reports.map(r=>({
    round:r.round,engine:r.engine,gradedWith:r.gradedWith,nextRubric:r.next.version,nextEngine:r.next.engine,
    opportunities:r.events.length,frozen:{OPAI:r.frozen.OPAI.overall,Astra:r.frozen.Astra.overall},
    adaptive:{OPAI:r.adaptive.OPAI.overall,Astra:r.adaptive.Astra.overall}}))};
  save(root+"/roger-deck-rubric-index.json",index);
  const latest=reports.at(-1).next;
  const criteria={},astraEvidence={};
  for(const report of reports)for(const event of report.events){
    criteria[event.id]=event.detail;
    if(event.actor==="Astra"){
      const data=astraEvidence[event.id]??={count:0,misses:0};
      data.count++;data.misses+=1-event.quality;
    }
  }
  save("public/roger-rubric.json",{...index,latest,criteria,astraEvidence});

}
export function backfill(){
  let last=0;
  while(existsSync(folder(last+1)+"/analysis.json"))updateRoundRubric(++last,false);
  if(last)writeIndex(last);
}
export function coachingWeights(round){
  return round===1?nextWeights({}):read(folder(round-1)+"/deck-rubric.json").next.weights;
}
