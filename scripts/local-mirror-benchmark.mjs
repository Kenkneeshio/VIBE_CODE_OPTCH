import assert from "node:assert/strict";
import {readFileSync,appendFileSync,writeFileSync,renameSync,existsSync,openSync,closeSync,unlinkSync,mkdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {gzipSync,gunzipSync} from "node:zlib";
import {join} from "node:path";
import {availableParallelism} from "node:os";
import {isMainThread,Worker,workerData} from "node:worker_threads";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";
import {retainJournals} from "./benchmark-journals.mjs";

const series=workerData?.series??process.argv[2];
assert.match(series,/^[a-z0-9-]+$/);
const base=join("data/training",series),cache=join(".cache",series);
const read=file=>JSON.parse(readFileSync(file));
const s=read(join(base,"schedule.json"));
assert.equal(s.provider,"local");
const {model,sha256}=loadNeuralPolicy(s.neuralCheckpoint);
assert.equal(s.policySha256,sha256);
const policyBytes=readFileSync("data/local-action-policy.json");
assert.equal(createHash("sha256").update(policyBytes).digest("hex"),s.engineSha256);
const policy=JSON.parse(policyBytes);
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const ids=new Set(Object.keys(cards));
function atomic(file,bytes){
  const tmp=file+"."+process.pid+"."+(workerData?.id??"main")+".tmp";
  writeFileSync(tmp,bytes);renameSync(tmp,file);
}
function make(i){
  const g=s.games[i],deck=catalogDeck(readDeck(s.decks[i].text,cards,prints,ids));
  return createCatalogMatch(deck,deck,g.seed,s.first,s.optionsVersion,s.identicalOrder);
}
function decide(match,i) {
  const v=match.observe(),g=s.games[i],engine=s.arm==="engine" && v.activePlayer===g.opponentSeat;
  let command,reason;
  if(engine){
    match.bot(true,policy,true,true,true,true);
    const entry=match.trace.at(-1);command=entry.command;reason=entry.reason;
  }else{
    const choice=neuralChoice(match,model,v),a=v.legalActions.find(item=>item.actionId===choice.actionId);
    assert(a);command=a.command;reason=choice.reason;match.act(v.revision,a.actionId);
  }
  const index=v.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(command));
  return {revision:v.revision,seat:v.activePlayer,turn:v.turn,phase:v.phase,source:v.legalActions.length===1?"forced":engine?"engine":"neural",
    controller:engine?"localopaienginev0":"localopaimodelv0",checkpoint:engine?s.engineSha256:sha256,command,index,reason};
}
const lines=raw=>raw.toString("utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
function replayAndVerify(i,journal){
  const check=make(i),rows=lines(journal);
  for(const row of rows)assert.deepEqual(JSON.parse(JSON.stringify(decide(check,i))),row);
  const final=check.observe();assert(final.winner);
  const g=s.games[i],foe=g.opponentSeat;
  const named=seat=>seat===foe?s.opponentName:"OPAI";
  const winner=final.winner;
  const players=check.snapshot().state.players;
  const summary=p=>({life:p.life.length,hand:p.hand.length,deck:p.deck.length,characters:p.characters.filter(Boolean).length});
  return {game:i+1,leader:g.leader,name:s.decks[i].name,seed:g.seed,opponentSeat:foe,first:named(s.first),winner:named(winner),
    winnerSeat:winner,turn:final.turn,actions:rows.length,final:{opai:summary(players[foe==="p1"?1:0]),opponent:summary(players[foe==="p1"?0:1])}};
}
function container(games){return {model:"localopaimodelv0",modelSha256:sha256,opponent:s.model,effort:s.reasoning,identicalStartingOrder:s.identicalOrder,wins:games.filter(g=>g.winner==="OPAI").length,games};}
if(isMainThread){
  mkdirSync(cache,{recursive:true});
  const lock=join(cache,"running.lock");closeSync(openSync(lock,"wx"));process.on("exit",()=>{try{unlinkSync(lock);}catch{}});
  retainJournals(series,s.games.map((_,i)=>i+".jsonl"));
  const verify=process.argv.includes("--verify");
  const width=Math.min(s.gameCount,Math.max(1,Math.min(6,Math.floor(availableParallelism()/4))));
  await Promise.all(Array.from({length:width},(_,id)=>new Promise((resolve,reject)=>{
    const indices=s.games.map((_,i)=>i).filter(i=>i%width===id);
    const worker=new Worker(new URL(import.meta.url),{workerData:{series,indices,id,verify}});
    worker.on("error",reject);worker.on("exit",code=>code?reject(Error("Local benchmark worker "+id+" exited "+code)):resolve());
  })));
  const results=container(s.games.map((_,i)=>read(join(base,"game-"+(i+1)+".result.json")).games[0]));
  if(verify)assert.deepEqual(read(join(base,"results.json")),results);
  else atomic(join(base,"results.json"),JSON.stringify(results,null,2)+"\n");
  console.log(JSON.stringify({games:results.games.length,wins:results.wins,opponent:s.model,verified:true}));
}else{
  const active=[];
  for(const i of workerData.indices){
    const receipt=join(base,"game-"+(i+1)+".result.json"),zip=join(base,"game-"+(i+1)+".jsonl.gz");
    if(existsSync(receipt)){
      if(workerData.verify)assert.deepEqual(read(receipt),container([replayAndVerify(i,gunzipSync(readFileSync(zip)))]));
      continue;
    }
    assert(!workerData.verify,"Missing completed game");
    const file=join(cache,i+".jsonl"),match=make(i);
    for(const row of lines(readFileSync(file)))assert.deepEqual(JSON.parse(JSON.stringify(decide(match,i))),row);
    active.push({i,match,file,zip,receipt});
  }
  while(active.length){
    for(let j=active.length-1;j>=0;j--){
      const t=active[j],v=t.match.observe();assert(v.revision<3000);
      if(!v.winner){appendFileSync(t.file,JSON.stringify(decide(t.match,t.i))+"\n");continue;}
      const raw=readFileSync(t.file),g=replayAndVerify(t.i,raw);
      atomic(t.zip,gzipSync(raw,{level:9}));atomic(t.receipt,JSON.stringify(container([g]),null,2)+"\n");active.splice(j,1);
    }
  }
}
