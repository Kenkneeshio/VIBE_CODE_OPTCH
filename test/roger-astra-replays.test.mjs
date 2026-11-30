import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import test from "node:test";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const dir="data/training/roger-astra-three";
const read=p=>JSON.parse(readFileSync(p));
const schedule=read(dir+"/schedule.json"),cards=read("data/cards.json");
const policy=JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261130v6.6.json.gz")));
for(const [index,game] of schedule.games.entries()){
  test("Roger mirror replays Astra game "+(index+1)+" and audits new choices",()=>{
    const deck=catalogDeck(readDeck(schedule.decks[index].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
    const match=createCatalogMatch(deck,deck,game.seed,schedule.first,schedule.optionsVersion);
    const replay=JSON.parse(gunzipSync(readFileSync(dir+"/game-"+(index+1)+".json.gz")));
    const changes=[];
    for(const row of replay.actions){
      const view=match.observe();
      assert.equal(view.revision,row.revision);
      if(row.who==="OPAI"){
        const branch=hydrate(structuredClone(match.snapshot()));
        branch.bot(true,policy,true);
        const action=branch.trace.at(-1);
        if(JSON.stringify(action.command)!==JSON.stringify(row.command)){
          const offer=view.legalActions.find(o=>JSON.stringify(o.command)===JSON.stringify(action.command));
          assert.ok(offer);
          changes.push([view.revision,offer.summary,action.goalId]);
        }
      }
      match.command(view.revision,row.command);
    }
    assert.equal(match.observe().winner,game.astraSeat);
    const saved=match.snapshot();
    for(const seat of ["p1","p2"]){
      const counters=replay.actions.filter(a=>a.seat===seat && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(a.command.type)).length;
      assert.equal(saved.opaiMemory.counters[seat],counters);
    }
    const legacy={...saved};
    delete legacy.opaiMemory;
    assert.deepEqual(hydrate(legacy).snapshot().opaiMemory,saved.opaiMemory);
    assert.deepEqual(hydrate(saved).snapshot().opaiMemory,saved.opaiMemory);
    const expected=[
      [[14,"Play Yamato"],[67,"Gol.D.Roger attacks Edward.Newgate"]],
      [[18,"Play Douglas Bullet"],[81,"Roronoa Zoro attacks Gol.D.Roger"]],
      [[13,"Play Yamato"],[66,"Gol.D.Roger attacks Gol.D.Roger"],[109,"Gol.D.Roger attacks Edward.Newgate"]]
    ];
    for(const [revision,summary] of expected[index]){
      assert.equal(changes.find(change=>change[0]===revision)?.[1],summary);
    }
  });
}
