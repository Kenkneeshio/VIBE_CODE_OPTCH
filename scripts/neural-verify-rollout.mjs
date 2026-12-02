import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream,readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {encodeDecision,publicBattle} from "../neural-features.mjs";
import {beforeDecision,boardEncoder} from "../game-training.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";
import {schedule,tournamentSchedule} from "./neural-deck-pool.mjs";
import {trainingOpening} from "./neural-opening.mjs";

const [data,source,limitArg]=process.argv.slice(2);
const read=f=>JSON.parse(readFileSync(f,"utf8"));
const meta=read(data+".meta.json");
let pool;
if(meta.deckPoolSha){
  const bytes=readFileSync(process.env.OPAI_DECK_POOL);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),meta.deckPoolSha);
  const book=JSON.parse(bytes);
  pool=book.decks;
  if(meta.scheduleSeed!=null && meta.scheduleOffset!=null){
    const args=[book,meta.scheduleSeed,meta.scheduleOffset,meta.games];
    const event=meta.tournaments?tournamentSchedule(...args,meta.entrantsPerTournament):null;
    assert.deepEqual(meta.deckSchedule,event?.tables??schedule(...args));
    if(event)assert.deepEqual(meta.tournaments,event.events);
  }
}
const {model,sha256}=loadNeuralPolicy(source);
assert.equal(meta.modelSha,sha256);
const engineBytes=readFileSync("data/local-action-policy.json");
assert.equal(meta.engineSha,createHash("sha256").update(engineBytes).digest("hex"));
const engine=JSON.parse(engineBytes);
const cards=read("data/cards.json"),list=read("public/preloaded-decks.json").find(x=>x.name==="Gol D. Roger");
const deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const limit=Number(limitArg??meta.games);
assert.ok(Number.isSafeInteger(limit)&&limit>0);
const selected=new Set(Array.from({length:Math.min(limit,meta.games)},(_,i)=>Math.floor(i*meta.games/Math.min(limit,meta.games))));
const found=new Set(), rows=new Map();
let verifiedActions=0,verifiedDecisions=0;
for await(const line of createInterface({input:createReadStream(data),crlfDelay:Infinity})){
  // The collector serializes game first; skip large feature arrays for unsampled games.
  const id=Number(/^\{"game":(\d+),/.exec(line)?.[1]);
  assert.ok(Number.isInteger(id));
  if(!selected.has(id))continue;
  const row=JSON.parse(line);
  assert.equal(row.group,meta.seed+"/"+id);
  assert.ok(!rows.has(row.ply));
  rows.set(row.ply,row);
  if(!row.replay)continue;
  const replay=row.replay;
  assert.equal(replay.opponentSha,meta.trainingOpponent==="same-neural-checkpoint"?sha256:meta.engineSha);
  const seats=pool?meta.deckSchedule[id].map(i=>pool[i]):[deck,deck];
  if(pool)assert.deepEqual(replay.decks,seats.map(d=>d.id));
  if(replay.opening)assert.deepEqual(trainingOpening(seats,row.group,id),replay.opening);
  const match=createCatalogMatch(...seats,row.group,replay.first??"p1",4,false,replay.opening?.winner);
  let view=match.observe();
  for(const [ply,a] of replay.actions.entries()){
    assert.equal(view.activePlayer,a.seat);
    if(a.seat===replay.student || meta.learningSeats==="both"){
      if(meta.policyMenuVersion===1)view=match.policyView(view);
      const r=rows.get(ply);
      const index=view.legalActions.length===1?0:r.played;
      if(r){
        assert.equal(r.seat,a.seat);
        assert.equal(r.outcome,Number(replay.winner===a.seat));
        assert.deepEqual(encodeDecision(view,publicBattle(match),model.encoderVersion),r.features);
        if(meta.boardEncoder){assert.equal(meta.boardEncoder,boardEncoder);assert.deepEqual(beforeDecision(view),r.publicBoard);}
        rows.delete(ply);verifiedDecisions++;
      }
      const option=view.legalActions[index];
      assert.equal(JSON.stringify(option.command),JSON.stringify(a.action));
      view=match.act(view.revision,option.actionId);
    }else if(meta.trainingOpponent==="same-neural-checkpoint"){
      const c=neuralChoice(match,model,view);
      view=match.act(view.revision,c.actionId);
    }else{
      assert.equal(meta.frozenOpponentPool.length,0);
      view=match.bot(true,engine,false,false,false,false,0);
    }
    assert.equal(JSON.stringify(match.trace.at(-1).command),JSON.stringify(a.action));
    verifiedActions++;
  }
  assert.equal(view.winner,replay.winner);assert.equal(rows.size,0);
  assert.ok(!found.has(id));found.add(id);
}
assert.equal(found.size,selected.size);
console.log(JSON.stringify({verified:true,deals:found.size,verifiedActions,verifiedDecisions,modelSha:sha256}));
