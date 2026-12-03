import {retainJournals} from "./benchmark-journals.mjs";
import { readFileSync,existsSync,appendFileSync,writeFileSync,renameSync,mkdirSync,openSync,closeSync,unlinkSync } from "node:fs";
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import { askOpenRouter } from "./openclaw-benchmark.mjs";
import { askDesktop } from "../codex-app-server.mjs";
import { createCatalogMatch,catalogDeck } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { loadNeuralPolicy,neuralChoice } from "../neural-controller.mjs";
import { publicBattle } from "../neural-features.mjs";

const series=process.argv[2] || "random-rematch-10";
assert.match(series,/^[a-z0-9-]+$/);
const load=p=>JSON.parse(readFileSync(p)),dir=".cache/"+series;
mkdirSync(dir,{recursive:true});
const schedule=load("data/training/"+series+"/schedule.json"),cards=load("data/cards.json"),ids=new Set(Object.keys(cards)),prints=load("data/oppp-print-codes.json");
const openRouter=schedule.provider==="openrouter";
const secondPaid=schedule.otherModel;
if(secondPaid)assert(openRouter && secondPaid==="gpt-6.2-astra" && schedule.otherReasoning===schedule.reasoning && schedule.shadowOnly);
const otherName=secondPaid?"Astra AI":"OPAI";
const opponentName=openRouter?schedule.opponentName:"Astra AI";
const opponentSeat=g=>g.opponentSeat??g.astraSeat;
assert.equal(schedule.games.length,schedule.gameCount ?? 10);assert.equal(schedule.games.length,schedule.decks.length);if(schedule.paired){
  const pairs=schedule.games.length/2;
  assert(Number.isInteger(pairs));assert.equal(new Set(schedule.games.map(g=>g.seed)).size,pairs);
  for(let i=0;i<pairs;i++){
    const a=schedule.games[i],b=schedule.games[i+pairs];
    assert.equal(a.seed,b.seed);assert.notEqual(opponentSeat(a),opponentSeat(b));
    assert.equal(schedule.decks[i].text,schedule.decks[i+pairs].text);
  }
}else assert.equal(new Set(schedule.games.map(g=>g.seed)).size,schedule.games.length);
assert.equal(schedule.model,openRouter?"deepseek/deepseek-v4.1-flash-1017":"gpt-6.2-astra");
const pinned="data/training/"+series+"/policy.json";
const archive=/^Opai\d{8}v\d+\.\d+$/.test(schedule.version) ? "data/policies/"+schedule.version+".json.gz" : null;
const neural=schedule.neuralCheckpoint?loadNeuralPolicy(schedule.neuralCheckpoint):null;
const raw=neural?null:existsSync(pinned)?readFileSync(pinned):archive && existsSync(archive)?gunzipSync(readFileSync(archive)):readFileSync("data/local-action-policy.json");
assert.equal(neural?.sha256??createHash("sha256").update(raw).digest("hex"),schedule.policySha256);
const policy=neural?null:JSON.parse(raw);
const effort=schedule.reasoning??"low";
if(neural && existsSync(join("data/training",series,"results.json"))){
 execFileSync(process.execPath,["scripts/verify-neural-astra.mjs",series],{stdio:"inherit"});
 process.exit(0);
}
const decks=schedule.decks.map(b=>catalogDeck(readDeck(b.text,cards,prints,ids)));
const refs=decks.map(d=>Object.fromEntries([d.leader,...Object.keys(d.cards)].map(k=>{const c=cards[k];return [k,[d.cards[k]||1,c.name,c.cost,c.power,c.counter,c.traits,c.effect,c.trigger]]})));
const write=(name,data)=>{
 const path=join(dir,name),temp=path+"."+process.pid+".tmp";
 writeFileSync(temp,JSON.stringify(data));
 for(let attempt=0;;attempt++){
   try{renameSync(temp,path);return;}
   catch(e){if(!["EPERM","EBUSY","EACCES"].includes(e.code)||attempt>=7)throw e;}
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,12*(attempt+1));
 }
};
const atomicLog=(file,obj)=>appendFileSync(join(dir,file),JSON.stringify(obj)+"\n");
const rows=file=>existsSync(join(dir,file))?readFileSync(join(dir,file),"utf8").trim().split("\n").filter(Boolean).map(x=>JSON.parse(x)):[];
function compact(v){
 const card=c=>[c.instanceId,c.cardNumber,c.cost,c.power,c.rested,c.don,c.statuses];
 const player=p=>({leader:card(p.leader),board:p.board.map(card),stage:p.stage&&card(p.stage),hand:p.hand?.map(card),handCount:p.handCount,life:p.lifeCount,deck:p.deckCount,don:[p.activeDon,p.restedDon],trash:p.trash.map(c=>c.cardNumber),faceUpLife:p.faceUpLife});
 return {turn:v.turn,phase:v.phase,self:player(v.self),opponent:player(v.opponent),prompt:v.prompt,
 options:v.legalActions.map(a=>[a.summary,a.command])};
}
const dbin=process.env.CODEX_APP_RUNTIME_CLI_PATH || process.env.GAME_CODEX_BIN;
if((!openRouter||secondPaid)&&!dbin)throw Error("Desktop Codex executable required.");
async function ask(prompt,research=false,requestContext=[],model=schedule.model){
 const parse=text=>JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g,""));
 if(model.startsWith("deepseek/"))return parse(await askOpenRouter({prompt,model,effort,dir,context:requestContext}));
 const key=createHash("sha256").update(JSON.stringify([model,effort,prompt])).digest("hex");
 const saved=join(dir,"astra-responses",key+".json");
 if(existsSync(saved))return load(saved);
 const value=parse(await askDesktop(dbin,model,prompt,tmpdir(),research,effort));
 mkdirSync(join(dir,"astra-responses"),{recursive:true});
 write("astra-responses/"+key+".json",value);
 return value;
}
const lock=join(dir,"running.lock");
const fd=openSync(lock,"wx");closeSync(fd);process.on("exit",()=>{try{unlinkSync(lock)}catch{}});
retainJournals(series,[...schedule.games.map((_,i)=>i+".jsonl"),"rejections.jsonl",...(openRouter?["provider-calls.jsonl"]:[])]);
const games=schedule.games.map((g,i)=>{
 const deck=decks[i],m=createCatalogMatch(deck,deck,g.seed,schedule.first??"coin",schedule.optionsVersion ?? 1,schedule.identicalOrder===true),file=i+".jsonl";
 let first;
 for(const r of rows(file)){
  const v=m.observe();if(!first && !m.snapshot().state.pregame)first=v.turnPlayer;assert.equal(r.revision,v.revision);
  if(r.source===schedule.model){assert.deepEqual(JSON.parse(JSON.stringify(v.legalActions[r.index].command)),r.command);}
  m.command(r.revision,r.command);
 }
 return {...g,opponentSeat:opponentSeat(g),m,file,i,first,v:m.observe(),seen:new Set()};
});
function record(g,v,source,command,index,reason,shortTerm,longTerm,goalId,shadow){
 atomicLog(g.file,{revision:v.revision,turn:v.turn,phase:v.phase,seat:v.activePlayer,source,version:schedule.version,
   ...(neural?{controller:v.activePlayer===g.opponentSeat?schedule.model:(secondPaid??"localopaimodelv0"),...((v.activePlayer===g.opponentSeat||secondPaid)?{effort}:{checkpoint:neural.sha256})}:{}),
   command,index,reason,shortTerm,longTerm,goalId,...(shadow?{shadow}:{}),...(source==="local" && g.m.trace.at(-1)?.strategyChecks?{strategyChecks:g.m.trace.at(-1).strategyChecks}:{}),...(source==="local" && g.m.trace.at(-1)?.search?{search:g.m.trace.at(-1).search}:{}),...(source===schedule.model||neural?{view:v}:{})});
 if(g.v.winner){
  if(neural)execFileSync(process.execPath,["scripts/verify-neural-astra.mjs",series,"--capture",String(g.i+1)],{stdio:"ignore"});
  console.log(JSON.stringify({match:g.i+1,deck:schedule.decks[g.i].name,first:g.first===g.opponentSeat?opponentName:otherName,winner:g.v.winner===g.opponentSeat?opponentName:otherName,turn:g.v.turn}));
 }
}
function prepare(g){
 while(!g.v.winner){
  const v=g.v;if(!g.first && !g.m.snapshot().state.pregame)g.first=v.turnPlayer;if(v.revision>=3000)throw Error("Game action limit "+g.i);
  if((v.activePlayer===g.opponentSeat || secondPaid) && v.legalActions.length>1)return true;
  if(v.activePlayer===g.opponentSeat || secondPaid){
   const a=v.legalActions[0];g.v=g.m.act(v.revision,a.actionId);record(g,v,"forced",a.command,0,"Only legal move.",a.summary,"Forced resolution; no strategic choice.");
  }else if(neural){
   const choice=neuralChoice(g.m,neural.model,v);
   const index=v.legalActions.findIndex(a=>a.actionId===choice.actionId);
   const a=v.legalActions[index];g.v=g.m.act(v.revision,a.actionId);
   record(g,v,v.legalActions.length===1?"forced":"neural",a.command,index,choice.reason);
  }else{
   g.v=g.m.bot(true,policy,true);const entry=g.m.trace.at(-1);record(g,v,"local",entry.command,undefined,entry.reason,entry.shortTerm,entry.longTerm,entry.goalId);
  }
 }
 return false;
}
async function advanceBatch(input){
 const pending=input.filter(prepare);
 if(!pending.length)return;
 const context=Object.fromEntries(pending.map(g=>[g.i,refs[g.i]]));
 const prompt="Play each independent One Piece TCG position as the active seat. Both seats have the listed deck. Select the strongest legal move now. Return only JSON keyed by game number. Each value has index (zero-based integer), reason (brief public tactical annotation), shortTerm and longTerm (compact goal labels). Do not use tools. "+JSON.stringify({context,plans:matchPlans,positions:pending.map(g=>({game:g.i,leader:g.leader,...compact(g.v),battle:publicBattle(g.m),avoidInvalidIndices:[...g.seen],...(g.responseAttempt?{retry:g.responseAttempt}:{})}))});
 const shadows=new Map(pending.map(g=>[g.i,neural?neuralChoice(g.m,neural.model,g.v):null]));
 const model=pending[0].v.activePlayer===pending[0].opponentSeat?schedule.model:secondPaid;
 assert(model && pending.every(g=>(g.v.activePlayer===g.opponentSeat?schedule.model:secondPaid)===model));
 const choices=await ask(prompt,false,pending.map(g=>({game:g.i+1,revision:g.v.revision,...(g.responseAttempt?{attempt:g.responseAttempt}:{})})),model);
 for(const g of pending){
  const v=g.v,answer=choices[g.i],index=answer?.index,a=v.legalActions[index];
  if(!["reason","shortTerm","longTerm"].every(k=>typeof answer?.[k]==="string" && answer[k].trim()) || !Number.isInteger(index)||!a)throw Error("Invalid model answer for game "+g.i);
  if(g.seen.has(index))throw Error("Model repeated rejected move at "+g.i+"/"+v.revision);
  try {g.v=g.m.act(v.revision,a.actionId);}
  catch(e){g.seen.add(index);atomicLog("rejections.jsonl",{game:g.i,revision:v.revision,index,error:e.message});continue;}
  g.seen.clear();record(g,v,model,a.command,index,answer.reason.trim().slice(0,600),answer.shortTerm.trim().slice(0,600),answer.longTerm.trim().slice(0,600),undefined,shadows.get(g.i)?{checkpoint:neural.sha256,actionId:shadows.get(g.i).actionId,index:v.legalActions.findIndex(x=>x.actionId===shadows.get(g.i).actionId),agrees:shadows.get(g.i).actionId===a.actionId}:undefined);
 }
}

let matchPlans;
if(neural && games.some(g=>!g.v.winner)){
 const file=join(dir,"matchup-plans.json");
 if(schedule.briefingSource){
   const raw=readFileSync(schedule.briefingSource);
   const bytes=schedule.experiment==="karoo-mirror-20261201"?raw.toString("utf8").replace(/\r\n/g,"\n"):raw;
   assert.equal(createHash("sha256").update(bytes).digest("hex"),schedule.briefingSha256);
   matchPlans=JSON.parse(raw);
 }else if(existsSync(file))matchPlans=load(file);
 else{
   matchPlans=await ask("Prepare a short matchup brief for each One Piece TCG mirror below. Each list is used by both seats. Consult official Bandai card/rules resources using web search. Return only a JSON object keyed by leader card ID, each value with a one-sentence opening priority, win condition, and source URL. "+JSON.stringify(refs),true);
   write("matchup-plans.json",matchPlans);
 }
}
function publishStatus(){
 write("status.json", games.map(g=>({match:g.i+1,deck:schedule.decks[g.i].name,revision:g.v.revision,turn:g.v.turn,
 first:g.first ? (g.first===g.opponentSeat?opponentName:otherName) : null,winner:g.v.winner ? (g.v.winner===g.opponentSeat?opponentName:otherName) : null})));
}
if(openRouter||schedule.paired||schedule.experiment==="karoo-mirror-20261201"){
 // One position per inference keeps paired seats and hidden information isolated.
 let next=0, failure;
 async function play(){
   while(!failure && next<games.length){
     const g=games[next++];
     try{
       let invalid=0;
       while(!g.v.winner&&!failure){
         if(existsSync(join(dir,"drain.request")))throw Error("Operator checkpoint handoff; journals are current");
         try{await advanceBatch([g]);invalid=0;g.responseAttempt=0;}
         catch(e){
           const timeout=!openRouter && /timed out|disconnected|temporarily unavailable/i.test(e.message);
           if(!timeout && !/Invalid model answer|JSON|repeated rejected move/i.test(e.message))throw e;
           if(++invalid>=3)throw e;
           g.responseAttempt=invalid;
           atomicLog("rejections.jsonl",{game:g.i,revision:g.v.revision,error:timeout?"Desktop inference timed out":"Invalid structured choice",attempt:invalid});
         }
         publishStatus();
       }
     }catch(e){failure=e;}
   }
 }
 publishStatus();
 if(existsSync(join(dir,"spool.enabled"))){
   const firstPending=games.find(g=>!g.v.winner);
   if(firstPending){await advanceBatch([firstPending]);publishStatus();}
 }
 const parallel=openRouter?Number(process.env.OPAI_OPENROUTER_CONCURRENCY??(existsSync(join(dir,"spool.enabled"))?16:6)):10;
 assert(Number.isInteger(parallel)&&parallel>=1&&parallel<=30,"OpenRouter concurrency must be 1–30");
 await Promise.all(Array.from({length:Math.min(parallel,games.length)},play));
 if(failure)throw failure;
}else{
 while(games.some(g=>!g.v.winner)){
   const outcomes=await Promise.allSettled([advanceBatch(games.slice(0,5)),advanceBatch(games.slice(5))]);
   publishStatus();
   for(const outcome of outcomes)if(outcome.status==="rejected")throw outcome.reason;
 }
}
if(neural){
 execFileSync(process.execPath,["scripts/verify-neural-astra.mjs",series,"--capture"],{stdio:"inherit"});
 execFileSync(process.execPath,["scripts/neural-game-corpus.mjs"],{stdio:"inherit"});
}
