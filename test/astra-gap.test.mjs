import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {newKnowledge,trackKnowledge,fillKnownSlots} from "../scripts/search-knowledge.mjs";
import {sampleWorld} from "../scripts/search-world.mjs";

const fixture=JSON.parse(readFileSync(new URL("./fixtures/round19-hand-return.json",import.meta.url)));
test("round 19 game 292 lets the responder bottom each offered card and rejects the other hand",()=>{
  const m=createCatalogMatch(...fixture.decks,fixture.seed,"coin",4,false);
  for(const cmd of fixture.commands)m.command(m.observe().revision,cmd);
  const v=m.observe(),snap=m.snapshot();
  assert.equal(v.prompt.promptType,"SELECT_TARGET");assert.equal(v.legalActions.length,3);
  for(const action of v.legalActions){
    const f=hydrate(structuredClone(snap)), hand=snap.state.players[1].hand;
    const pick=hand.find(c=>c.instanceId===action.command.selectedInstanceIds[0]);
    f.command(v.revision,action.command);
    const p=f.snapshot().state.players[1];assert.equal(p.hand.length,hand.length-1);
    assert.equal(p.deck.at(-1).cardId,pick.cardId);
  }
  assert.throws(()=>m.command(v.revision,{...v.legalActions[0].command,selectedInstanceIds:[snap.state.players[0].hand[0].instanceId]}));
  assert.equal(m.observe().revision,v.revision);
});
test("private arrangement and public reveal update separate seat memories",()=>{
  const memory=newKnowledge(), before={eventLog:[],players:[{deck:Array(8),hand:[]},{deck:Array(8),hand:[]}]};
  const after={eventLog:[{type:"CARDS_REVEALED",playerIndex:0,payload:{visibility:"BOTH",source:"search",cards:[{cardId:"Z"}]}}],
    players:[{deck:Array(7),hand:[{}]},before.players[1]]};
  const cards=["X","Y","Z"].map((cardId,i)=>({zone:"DECK",owner:0,cardId,instanceId:String(i)}));
  trackKnowledge(memory,{activePlayer:"p1",prompt:{cards}},
    {type:"ARRANGE_TOP_CARDS",destination:"bottom",orderedInstanceIds:["1","0"]},before,after);
  assert.deepEqual(memory[0].order,[null,null,null,null,null,"Y","X"]);
  assert.deepEqual(memory[1].hand,["Z"]);assert.equal(memory[1].order,null);
  const shuffled={...after,eventLog:[...after.eventLog,{type:"DECK_SHUFFLED",playerIndex:0,payload:{}}]};
  trackKnowledge(memory,{activePlayer:"p2"},{type:"PASS"},after,shuffled);
  assert.equal(memory[0].order,null);
  assert.throws(()=>fillKnownSlots({X:1},2,["X","X"]));
});
test("sampling depends only on known order, hand and public counts",()=>{
  const m=createCatalogMatch(...fixture.decks,"knowledge-invariance","p1"),mem=newKnowledge();
  let v=m.observe();
  while(v.phase!=="MAIN")v=m.act(v.revision,v.legalActions[0].actionId);
  const snap=structuredClone(m.snapshot()),actor=v.activePlayer==="p1"?0:1,p=snap.state.players[actor],enemy=snap.state.players[1-actor];
  mem[actor].order=Array(p.deck.length).fill(null);mem[actor].order[0]=p.deck[0].cardId;
  mem[actor].hand=[enemy.hand[0].cardId];
  const a=sampleWorld(m,v,"same",mem);
  for(const pl of snap.state.players)pl.deck.reverse();
  enemy.hand.reverse();
  const b=sampleWorld(hydrate(snap),v,"same",mem);
  assert.deepEqual(a.state.players,b.state.players);
  assert.equal(a.state.players[actor].deck[0].cardId,mem[actor].order[0]);
  assert(a.state.players[1-actor].hand.some(c=>c.cardId===mem[actor].hand[0]));
});
