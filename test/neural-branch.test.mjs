import test from "node:test";
import assert from "node:assert/strict";
import {sampleWorld,branchDecision} from "../scripts/neural-branch.mjs";
import {readFileSync} from "node:fs";
import {readDeck} from "../deck-box.mjs";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
const cards=load("data/cards.json"), list=load("public/preloaded-decks.json").find(d=>d.leader==="OP13-003");
const deck=catalogDeck(readDeck(list.text,cards,load("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
function position(){
  const m=createCatalogMatch(deck,deck,"branch-teacher-test","p1");
  let v=m.observe();
  while(v.phase!=="MAIN" || v.legalActions.length<2)v=m.bot(true,undefined,false,false,false,false,0);
  return m;
}
test("sampled worlds retain visible cards, known identities and card counts",()=>{
  const match=position(),actor=match.observe().activePlayer,s=match.snapshot();
  const me=actor==="p1"?0:1;
  s.state.players[me].life[0].face="UP";
  s.trace.push({command:{orderedInstanceIds:[s.state.players[me].deck[3].instanceId]}});
  const w=sampleWorld(s,actor,"test");
  assert.deepEqual(w,sampleWorld(s,actor,"test"));
  assert.deepEqual(w.state.players[me].hand,s.state.players[me].hand);
  assert.deepEqual(w.state.players[me].life[0],s.state.players[me].life[0]);
  assert.deepEqual(w.state.players[me].deck[3],s.state.players[me].deck[3]);
  for(const i of [0,1]){
    const ids=p=>[...p.deck,...p.life,...p.hand].map(c=>c.cardId).sort();
    assert.deepEqual(ids(s.state.players[i]),ids(w.state.players[i]));
    assert.notDeepEqual(s.state.players[i].deck,w.state.players[i].deck);
  }
});
test("matched terminal experiments leave live match unchanged and report truncated trials",()=>{
  const m=position(),v=m.observe(),s=structuredClone(m.snapshot());
  const teacher=hydrate(structuredClone(s));teacher.bot(true,undefined,false,false,false,false,0);
  const t=v.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(teacher.trace.at(-1).command));
  const result=branchDecision(m,t,(t+1)%v.legalActions.length,{seed:"branch-fixture",samples:2,candidates:2,stepLimit:0});
  assert.equal(result.chosen,t);assert.equal(result.comparisons.length,2);
  assert.ok(result.comparisons.every(r=>r.outcomes.length===2 && r.outcomes.every(v=>v===null)));
  assert.deepEqual(m.snapshot(),s);
});
