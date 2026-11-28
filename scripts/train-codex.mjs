import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogDeck, createCatalogMatch } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { briefing, lobbyFor } from "../match-lobby.mjs";
import { chooseCodexMove, prepareCodex, codexModels } from "../codex-opponent.mjs";

import { features, policyContext, candidateStep } from "./teacher-policy.mjs";

const model = process.argv[2] || "gpt-6.2-astra";
if (!codexModels.includes(model)) throw Error("Choose a supported Astra model.");
process.env.GAME_CODEX_BIN = process.env.CODEX_APP_RUNTIME_CLI_PATH || process.env.GAME_CODEX_BIN;
const dir = join(".cache","teacher-games",model);
mkdirSync(dir,{recursive:true});
const load = path => JSON.parse(readFileSync(new URL("../"+path,import.meta.url)));
const cards=load("data/cards.json"), prints=load("data/oppp-print-codes.json");
const builds=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
const ids=new Set(Object.keys(cards));
const decks=builds.map(b=>catalogDeck(readDeck(b.text,cards,prints,ids)));
const n=decks.length;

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
  const players=i%2?[b,a]:[a,b];
  const seed="astra-training-v1/"+pair;
  const match=createCatalogMatch(...players.map(j=>decks[j]),seed);
  const path=join(dir,i+".jsonl");
  const rows=existsSync(path)?readFileSync(path,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
  const record=row=>appendFileSync(path,JSON.stringify(row)+"\n");
  const context=briefing(lobbyFor(players.map(j=>decks[j])),teacher);
  let header=rows.shift();
  if(!header){
    context.plan=await prepareCodex(model,context);
    header={model,seed,teacher,builds:players.map(j=>builds[j].name),plan:context.plan};
    record(header);
  }else{
    if(header.model!==model || header.seed!==seed || JSON.stringify(header.builds)!==JSON.stringify(players.map(j=>builds[j].name)))throw Error("Checkpoint mismatch");
    context.plan=header.plan;
  }
  let v=match.observe();
  for(let k=0;!v.winner;k++){
    if(k>=1200)throw Error("Game action limit: "+i);
    const old=rows[k],previous=v;
    let row;
    if(old) {
      if(old.rev!==v.revision)throw Error("Replay revision mismatch");
      v=match.command(v.revision,old.command) || match.observe();
      row=old;
    }else{
      const teacherTurn=v.activePlayer===teacher;
      const multi=v.legalActions.length>1;
      if(teacherTurn){
        const id=multi?await chooseCodexMove(model,v,context):v.legalActions[0].actionId;
        const chosen=v.legalActions.findIndex(a=>a.actionId===id);
        const command=v.legalActions[chosen].command;
        row={rev:v.revision,source:multi?model:"forced",command,chosen};
        v=match.act(v.revision,id);
      }else{
        v=match.bot();
        row={rev:previous.revision,source:"builtin",command:match.trace.at(-1).command};
      }
      record(row);
    }
    if(row.source===model)learn(policyContext(previous),
      previous.legalActions.map(a=>features(previous,a)),row.chosen);
  }
  writeFileSync(join(dir,"progress.json"),JSON.stringify({completed:i+1,lastWinner:v.winner,model}));
  writeFileSync(join(dir,"candidate-policy.json"),JSON.stringify(counts));
  console.log(i+1,"of 100",builds[a].name,"vs",builds[b].name,v.winner);
}

// Evaluate the learned challenger against the existing AI on unseen seeds.
// Pair the same decks and positions with a built-in-versus-built-in control.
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
