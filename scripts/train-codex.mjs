import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogDeck, createCatalogMatch, leaderColors } from "../catalog-game.mjs";
import { createStoreMatch } from "../team-match.mjs";
import { readDeck } from "../deck-box.mjs";
import { briefing, lobbyFor } from "../match-lobby.mjs";
import { chooseCodexMove, prepareCodex, codexModels } from "../codex-opponent.mjs";

import { features, policyContext, candidateStep } from "./teacher-policy.mjs";

const model = process.argv[2] || "gpt-6.2-astra";
if (!codexModels.includes(model)) throw Error("Choose a supported Astra model.");
process.env.GAME_CODEX_BIN = process.env.CODEX_APP_RUNTIME_CLI_PATH || process.env.GAME_CODEX_BIN;
const format = process.argv[3] || "1v1";
if (!["1v1","2v2"].includes(format)) throw Error("Choose 1v1 or 2v2");
const team = format === "2v2";
const tournament = process.argv[4] === "tournament";
const batch=Number(process.argv[5] || 0);
if(!Number.isSafeInteger(batch) || batch<0) throw Error("Invalid tournament batch");
const dir = join(".cache","teacher-games",model,team ? "2v2" : "", tournament ? "tournament-"+batch : "");
mkdirSync(dir,{recursive:true});
const load = path => JSON.parse(readFileSync(new URL("../"+path,import.meta.url)));
const cards=load("data/cards.json"), prints=load("data/oppp-print-codes.json");
let builds=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
if(tournament){
  // Interleave leaders to avoid consecutive regions with identical matchups.
  const groups=new Map();
  for(const build of load("public/tournament-decks.json")){
    if(!groups.has(build.leader))groups.set(build.leader,[]);
    groups.get(build.leader).push(build);
  }
  const entrants=[];
  for(let pos=0;[...groups.values()].some(g=>pos<g.length);pos++)
    for(const group of groups.values())if(group[pos])entrants.push(group[pos]);
  const snapshot=join(dir,"entrants.json");
  if(batch*50>=entrants.length)throw Error("Batch outside tournament pool");
  builds=existsSync(snapshot)?JSON.parse(readFileSync(snapshot)):Array.from({length:50},(_,i)=>entrants[(batch*50+i)%entrants.length]);
  if(!existsSync(snapshot))writeFileSync(snapshot,JSON.stringify(builds));
}
const ids=new Set(Object.keys(cards));
const decks=builds.map(b=>catalogDeck(readDeck(b.text,cards,prints,ids)));
const n=decks.length;

function teamLineup(pair, flip) {
  const a=pair%n, b=(a+1+Math.floor(pair/n))%n;
  const taken=new Set([a,b]);
  function partner(i,start) {
    for(let k=0;k<n;k++){
      const j=(start+k)%n;
      if(!taken.has(j) && leaderColors(decks[i].leader)!==leaderColors(decks[j].leader)){
        taken.add(j);
        return j;
      }
    }
    throw Error("No legal team partner");
  }
  const c=partner(a,a+7), d=partner(b,b+13);
  return flip?[b,a,d,c]:[a,b,c,d];
}

const counts={};
function learn(context,options,chosen){
  for(const key of new Set(options.map(JSON.stringify))){
    const row=counts[JSON.stringify([context,key])] ??= {offered:0,chosen:0};
    row.offered++;
    if(key===JSON.stringify(options[chosen]))row.chosen++;
  }
}
for(let i=0;i<100;i++){
  const pair=Math.floor(i/2), teacher=i%2?"p2":"p1";
  const a=pair%n,b=(a+1+Math.floor(pair/n))%n;
  const players=team ? teamLineup(pair,i%2) : i%2?[b,a]:[a,b];
  const seed=(team?"astra-training-team-v1/":"astra-training-v1/")+pair;
  const lists=players.map(j=>decks[j]);
  const match=team?createStoreMatch(...lists,seed,1+i%2,true):createCatalogMatch(...lists,seed);
  const path=join(dir,i+".jsonl");
  const rows=existsSync(path)?readFileSync(path,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
  const record=row=>appendFileSync(path,JSON.stringify(row)+"\n");
  const lobby=lobbyFor(lists);
  const seats=team ? (i%2 ? ["B1","B2"] : ["A1","A2"]) : [teacher];
  const contexts=Object.fromEntries(seats.map(seat=>[seat,briefing(lobby,seat)]));
  let header=rows.shift();
  if(!header){
    for(const ctx of Object.values(contexts)) ctx.plan=await prepareCodex(model,ctx);
    header={model,seed,teacher,builds:players.map(j=>builds[j].name),plans:Object.fromEntries(seats.map(s=>[s,contexts[s].plan]))};
    record(header);
  }else{
    if(header.model!==model || header.seed!==seed || JSON.stringify(header.builds)!==JSON.stringify(players.map(j=>builds[j].name)))throw Error("Checkpoint mismatch");
    for(const seat of seats) contexts[seat].plan=header.plans?.[seat] ?? header.plan;
  }
  let v=match.observe();
  for(let k=0;!v.winner;k++){
    if(k>=(team?2400:1200))throw Error("Game action limit: "+i);
    const old=rows[k],previous=v;
    let row;
    if(old) {
      if(old.rev!==v.revision)throw Error("Replay revision mismatch");
      v=match.command(v.revision,old.command) || match.observe();
      row=old;
    }else{
      const context=contexts[v.activePlayer];
      const teacherTurn=Boolean(context);
      const multi=v.legalActions.length>1;
      if(teacherTurn){
        const choice=multi?await chooseCodexMove(model,v,context):{actionId:v.legalActions[0].actionId};
        const id=choice.actionId;
        const chosen=v.legalActions.findIndex(a=>a.actionId===id);
        const command=v.legalActions[chosen].command;
        row={rev:v.revision,source:multi?model:"forced",command,chosen,reason:choice.reason,shortTerm:choice.shortTerm,longTerm:choice.longTerm};
        v=match.act(v.revision,id);
      }else{
        v=match.bot();
        row={rev:previous.revision,source:"builtin",command:match.trace.at(-1).command};
      }
      row.seat=previous.activePlayer;
      if(team) row.table=previous.activeTable;
      record(row);
    }
    if(row.source===model)learn(policyContext(previous),
      previous.legalActions.map(a=>features(previous,a)),row.chosen);
  }
  writeFileSync(join(dir,"progress.json"),JSON.stringify({completed:i+1,lastWinner:v.winner,model,format,score:v.score}));
  writeFileSync(join(dir,"candidate-policy.json"),JSON.stringify(counts));
  if(team) writeFileSync(join(dir,i+".result.json"),JSON.stringify({players:header.builds,seats,winner:v.winner,score:v.score,tables:v.tables}));
  console.log(i+1,"of 100",builds[a].name,"vs",builds[b].name,v.winner);
}

// Evaluate the learned challenger against the existing AI on unseen seeds.
// Pair the same decks and positions with a built-in-versus-built-in control.
if(team) {
  const results=[];
  for(let pair=0;pair<n*2;pair++) for(const flip of [false,true]){
    const players=teamLineup(pair,flip), side=flip?"B":"A";
    const row={players:players.map(j=>builds[j].name),side};
    for(const variant of ["baseline","candidate"]){
      const match=createStoreMatch(...players.map(j=>decks[j]),"team-heldout/"+pair,flip?2:1,true);
      let view=match.observe();
      for(let k=0;!view.winner && k<2400;k++)
        view=variant==="candidate" && view.activePlayer.startsWith(side) ? candidateStep(match,view,counts) : match.bot();
      row[variant]={winner:view.winner,score:view.score,tables:view.tables};
    }
    results.push(row);
  }
  writeFileSync(join(dir,"heldout.json"),JSON.stringify(results,null,2));
} else {
const results=builds.map(b=>({name:b.name,games:0,baselineWins:0,candidateWins:0,stalls:0}));
for(let i=0;i<n;i++)for(let offset=1;offset<n;offset++)for(const side of ["p1","p2"]){
  const j=(i+offset)%n, players=side==="p1"?[i,j]:[j,i];
  const args=[...players.map(k=>decks[k]),"teacher-heldout/"+i+"/"+j];
  for(const variant of ["baseline","candidate"]){
    const m=createCatalogMatch(...args);
    let v=m.observe();
    for(let step=0;!v.winner && step<1200;step++)
      v=variant==="candidate" && v.activePlayer===side ? candidateStep(m,v,counts) : m.bot();
    if(!v.winner)results[i].stalls++;
    if(v.winner===side)results[i][variant+"Wins"]++;
  }
  results[i].games++;
}
writeFileSync(join(dir,"heldout.json"),JSON.stringify(results,null,2));
}
