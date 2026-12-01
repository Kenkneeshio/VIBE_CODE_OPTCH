// Build a local shortlist. No model client or network access is needed.
import {createReadStream,existsSync,readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createInterface} from "node:readline";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralScores} from "../neural-controller.mjs";
import {encodeDecision,encoderVersion,publicBattle} from "../neural-features.mjs";
import {sampledPolicy,seeded} from "./neural-rl-collect.mjs";

const [modelPath,output,...datasets]=process.argv.slice(2);
const {model,sha256}=loadNeuralPolicy(modelPath);
const read=p=>JSON.parse(readFileSync(p));
const cards=read("data/cards.json");
const list=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
const deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const engine=read("data/local-action-policy.json");
const positions=[];
for(const file of datasets){
  const meta=read(file+".meta.json");
  assert.equal(meta.modelSha,sha256);
  let pending=[];
  for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
    if(!line.includes('"branch":')&&!line.includes('"replay":'))continue;
    const r=JSON.parse(line);
    if(r.branch && r.branch.wins[0]!==r.branch.wins[1]){
      const scores=neuralScores(model,r.features);
      const best=scores.indexOf(Math.max(...scores));
      const [a,b]=r.branch.alternatives;
      // Spend a review only when the greedy action actually lost a tested continuation.
      const lost=r.branch.wins[0]?b:a;
      if(best===lost)pending.push({ply:r.ply,group:r.group,local:best,rival:lost===a?b:a,
        margin:Math.abs(scores[a]-scores[b])});
    }
    if(!r.replay)continue;
    if(pending.length){
      const m=createCatalogMatch(deck,deck,r.group,"p1",meta.menuRevision,false);
      for(const [ply,step] of r.replay.actions.entries()){
        const v=m.observe(), p=pending.find(x=>x.ply===ply);
        if(p){
          assert.equal(p.group,r.group);
          const choices=v.legalActions.map(a=>({command:a.command,label:a.summary}));
          const question={turn:v.turn,turnPlayer:v.turnPlayer,turnPhase:v.turnPhase,battleStep:v.battleStep,
            phase:v.phase,seat:v.activePlayer,self:v.self,opponent:v.opponent,prompt:v.prompt,battle:publicBattle(m),choices};
          const key=createHash("sha256").update(JSON.stringify(question)).digest("hex");
          positions.push({...p,key,datasetSha:meta.dataSha256,question,snapshot:structuredClone(m.snapshot()),
            engineSeat:meta.trainingOpponent==="frozen-engine"?(r.replay.student==="p1"?"p2":"p1"):null,
            features:encodeDecision(v,question.battle,encoderVersion),
            signature:[v.phase,choices[p.local].command.type,choices[p.rival].command.type].join("/")});
        }
        m.command(v.revision,step.action);
      }
      assert.equal(m.observe().winner,r.replay.winner);
    }
    pending=[];
  }
}
function continuation(p,first,trial){
  const m=hydrate(structuredClone(p.snapshot)), start=m.observe(), seat=start.activePlayer;
  let v=m.act(start.revision,start.legalActions[first].actionId);
  const random={p1:seeded(p.key+"/"+trial+"/p1"),p2:seeded(p.key+"/"+trial+"/p2")};
  for(let steps=0;!v.winner && steps<2000;steps++){
    if(v.activePlayer===p.engineSeat){
      v=m.bot(true,engine,false,false,false,false,0);
    }else{
      let choice=0;
      if(v.legalActions.length>1){
        const scores=neuralScores(model,encodeDecision(v,publicBattle(m),encoderVersion));
        choice=sampledPolicy(scores,.65,random[v.activePlayer]()).index;
      }
      v=m.act(v.revision,v.legalActions[choice].actionId);
    }
  }
  assert(v.winner);
  return Number(v.winner===seat);
}
const signatures=new Set(),shortlist=[],resolvedLocally=[];
let screened=0;
for(const p of positions.sort((a,b)=>a.margin-b.margin)){
  const cached=createHash("sha256").update(JSON.stringify([p.key,"gpt-6.2-astra","low"])).digest("hex");
  if(existsSync("runtime/training/coach-cache/"+cached+".json"))continue;
  if(signatures.has(p.signature))continue;
  const evidence={rivalBetter:0,localBetter:0,ties:0};
  for(let trial=0;trial<8;trial++){
    const delta=continuation(p,p.rival,trial)-continuation(p,p.local,trial);
    evidence[delta===0?"ties":delta>0?"rivalBetter":"localBetter"]++;
  }
  screened++;
  if(evidence.rivalBetter+evidence.localBetter<2)continue;
  const row={...p,evidence};
  delete row.snapshot;
  signatures.add(p.signature);
  if(Math.max(evidence.rivalBetter,evidence.localBetter)>=5 && Math.min(evidence.rivalBetter,evidence.localBetter)===0){
    resolvedLocally.push(row);
    continue;
  }
  shortlist.push(row);
  if(shortlist.length===5)break;
}
writeFileSync(output,JSON.stringify({modelSha:sha256,encoderVersion,paidCalls:0,eligible:positions.length,screened,resolvedLocally,
  instruction:"Send only question to a teacher. Request best and runner-up indices plus one short tactical reason. Cache the answer by key and teacher version.",shortlist},null,2));
