import {retainJournals} from "./benchmark-journals.mjs";
import { readFileSync,statSync,existsSync,appendFileSync,writeFileSync,renameSync,mkdirSync,openSync,closeSync,unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { askDesktop } from "../codex-app-server.mjs";
import { createCatalogMatch,catalogDeck } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { features,policyContext,candidateStep } from "./teacher-policy.mjs";

const load=p=>JSON.parse(readFileSync(p)),dir=".cache/astra-mirror-30";
mkdirSync(dir,{recursive:true});
const schedule=load("scripts/astra-mirror-30.json"),cards=load("data/cards.json"),ids=new Set(Object.keys(cards)),prints=load("data/oppp-print-codes.json");
assert.equal(schedule.games.length,30);assert.equal(new Set(schedule.games.map(g=>g.seed)).size,30);
assert.equal(schedule.model,"gpt-6.2-astra");
const decks=new Map(schedule.decks.map(b=>[b.leader,catalogDeck(readDeck(b.text,cards,prints,ids))]));
const refs=Object.fromEntries([...decks].map(([id,d])=>[id,Object.fromEntries([id,...Object.keys(d.cards)].map(k=>{const c=cards[k];return [k,[d.cards[k]||1,c.name,c.cost,c.power,c.counter,c.traits,c.effect,c.trigger]]}))]));
const write=(name,data)=>{const p=join(dir,name);writeFileSync(p+".tmp",JSON.stringify(data));renameSync(p+".tmp",p)};
const atomicLog=(file,obj)=>appendFileSync(join(dir,file),JSON.stringify(obj)+"\n");
const rows=file=>existsSync(join(dir,file))?readFileSync(join(dir,file),"utf8").trim().split("\n").filter(Boolean).map(x=>JSON.parse(x)):[];
const counts={};let observations=0;
function learn(view,index){
 const options=view.legalActions.map(a=>JSON.stringify(features(view,a)));
 for(const opt of new Set(options)){
  const k=JSON.stringify([policyContext(view),opt]);
  const h=counts[k]??={offered:0,chosen:0};h.offered++;if(opt===options[index])h.chosen++;
 }
 observations++;
}
function compact(v){
 const card=c=>[c.instanceId,c.cardNumber,c.cost,c.power,c.rested,c.don,c.statuses];
 const player=p=>({leader:card(p.leader),board:p.board.map(card),stage:p.stage&&card(p.stage),hand:p.hand?.map(card),handCount:p.handCount,life:p.lifeCount,deck:p.deckCount,don:[p.activeDon,p.restedDon],trash:p.trash.map(c=>c.cardNumber),faceUpLife:p.faceUpLife});
 return {turn:v.turn,phase:v.phase,self:player(v.self),opponent:player(v.opponent),prompt:v.prompt,
 options:v.legalActions.map(a=>[a.summary,a.command])};
}
const dbin=process.env.CODEX_APP_RUNTIME_CLI_PATH || process.env.GAME_CODEX_BIN;
if(!dbin)throw Error("Desktop Codex executable required.");
async function ask(prompt,research=false){
 const text=await askDesktop(dbin,schedule.model,prompt,tmpdir(),research);
 return JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g,""));
}
const lock=join(dir,"running.lock");
const fd=openSync(lock,"wx");closeSync(fd);process.on("exit",()=>{try{unlinkSync(lock)}catch{}});
let plans;
if(existsSync(join(dir,"plans.json"))) plans=load(join(dir,"plans.json"));
else{
 // Keep matchup references local to avoid extra paid preparation calls.
 // Only game decisions incur new model calls.
 plans=Object.fromEntries(schedule.decks.map(d=>[d.leader,
   "Mirror game. Evaluate mulligan, DON curve and defense against your own submitted list. "+
   (d.source || "Use the supplied card text and leader restrictions.")]));
 write("plans.json",plans);
}
retainJournals("astra-mirror-30",schedule.games.map((_,i)=>i+".jsonl"));
const games=schedule.games.map((g,i)=>{
 const deck=decks.get(g.leader),m=createCatalogMatch(deck,deck,g.seed,"coin",schedule.optionsVersion ?? 1),file=i+".jsonl";
 for(const r of rows(file)){
  const v=m.observe();assert.equal(r.revision,v.revision);
  if(r.source===schedule.model){assert.deepEqual(JSON.parse(JSON.stringify(v.legalActions[r.index].command)),r.command);learn(v,r.index);}
  m.command(r.revision,r.command);
 }
 return {...g,m,file,i,v:m.observe(),seen:new Set()};
});
let live=existsSync(join(dir,"promoted.json"))?load(join(dir,"promoted.json")):{version:0,counts:{}};
const report=()=>write("results.json",{model:schedule.model,reasoning:"low",observations,version:live.version,games:games.map(({i,leader,seed,astraSeat,v})=>({i,leader,seed,astraSeat,revision:v.revision,winner:v.winner}))});
const trainedGames=rows("per-game.jsonl").map(r=>r.game);
let perGameRanker=trainedGames.length ? load(join(dir,"policy-"+trainedGames.length+".json")) : null;
function trainAfterGame(g,backfilled=false){
 if(!g.v.winner || trainedGames.includes(g.i))return;
 trainedGames.push(g.i);
 for(const script of ["fit-mirror-ranker","fit-mirror-don"])
   execFileSync(process.execPath,["scripts/"+script+".mjs",trainedGames.join(",")]);
 perGameRanker={weights:load(join(dir,"ranker.json")),don:load(join(dir,"don-policy.json"))};
 write("policy-"+trainedGames.length+".json",perGameRanker);
 atomicLog("per-game.jsonl",{game:g.i,version:trainedGames.length,observations,backfilled});
}
for(const g of games.filter(g=>g.v.winner).sort((a,b)=>statSync(join(dir,a.file)).mtimeMs-statSync(join(dir,b.file)).mtimeMs))
 trainAfterGame(g,true);
function record(g,v,source,cmd,index,reason){
 atomicLog(g.file,{revision:v.revision,source,policy:live.version,perGamePolicy:trainedGames.length,seat:v.activePlayer,command:cmd,index,reason,...(source===schedule.model?{view:v}:{} )});
 if(source===schedule.model)learn(v,index);
 trainAfterGame(g);
}
function prepare(g){
 while(!g.v.winner){
  const v=g.v;if(v.revision>=1200)throw Error("Game action limit "+g.i);
  if(v.activePlayer===g.astraSeat && v.legalActions.length>1)return true;
  if(v.activePlayer===g.astraSeat){
   const a=v.legalActions[0];g.v=g.m.act(v.revision,a.actionId);record(g,v,"forced",a.command,0);
  }else{
   g.v=candidateStep(g.m,v,live.counts,perGameRanker);record(g,v,"local",g.m.trace.at(-1).command);
  }
 }
 return false;
}
function validate(){
 const round=observations;
 let wins=0,losses=0,stalls=0;
 for(const [id,d] of decks)for(let t=0;t<2;t++)for(const challenger of ["p1","p2"]){
  const m=createCatalogMatch(d,d,"mirror-validation/"+round+"/"+id+"/"+t,"coin");
  let v=m.observe();for(let k=0;!v.winner&&k<900;k++)v=candidateStep(m,v,v.activePlayer===challenger?counts:live.counts);
  if(!v.winner)stalls++;else if(v.winner===challenger)wins++;else losses++;
 }
 const promote=!stalls && wins>=25;
 atomicLog("validation.jsonl",{observations,wins,losses,stalls,promote});
 if(promote){live={version:round,counts:structuredClone(counts)};write("promoted.json",live);}
 write("candidate.json",{observations,counts});
}
let lastCheck=rows("validation.jsonl").at(-1)?.observations || 0;
async function advanceBatch(input){
 let pending=input.filter(prepare);
 if(!pending.length)return;
 const leaders=[...new Set(pending.map(g=>g.leader))];
 const context=Object.fromEntries(leaders.map(id=>[id,{plan:plans[id],list:refs[id]}]));
 const prompt="Play each independent One Piece TCG position as the active seat against a local bot. Same deck for both seats. Use card texts, preserve counters when winning, pay attention to target IDs. Options indexed from zero. Return ONLY a JSON object mapping each game number to an object with index (chosen integer) and reason (one short sentence naming the immediate tactical objective). Each game needs exactly one choice. Do not use tools. "+JSON.stringify({context,positions:pending.map(g=>({game:g.i,leader:g.leader,...compact(g.v),battle:g.m.snapshot().state.turn.battle,avoidInvalidIndices:[...g.seen]}))});
 const choices=await ask(prompt);
 for(const g of pending){
  const v=g.v,answer=choices[g.i],index=answer?.index,a=v.legalActions[index];
  if(typeof answer?.reason!=="string" || !answer.reason.trim() || !Number.isInteger(index)||!a)throw Error("Invalid model answer for game "+g.i);
  if(g.seen.has(index))throw Error("Model repeated rejected move at "+g.i+"/"+v.revision);
  try {g.v=g.m.act(v.revision,a.actionId);}
  catch(e){g.seen.add(index);atomicLog("rejections.jsonl",{game:g.i,revision:v.revision,index,error:e.message});continue;}
  g.seen.clear();record(g,v,schedule.model,a.command,index,answer.reason.trim().slice(0,600));
 }
}
for(let wave=0;wave<3;wave++){
 const group=games.filter(g=>g.i%3===wave);
 while(group.some(g=>!g.v.winner)){
  const outcomes=await Promise.allSettled([advanceBatch(group.slice(0,5)),advanceBatch(group.slice(5))]);
  report();
  if(observations-lastCheck>=100){validate();lastCheck=observations;}
  for(const o of outcomes)if(o.status==="rejected")throw o.reason;
 }
}
if(observations>lastCheck)validate();report();
