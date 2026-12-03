import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture, hydrate, hydrateRulesFixture} from "../catalog-game.mjs";
import {act, deck, field, giveAvailableDon, hand, start, target} from "./fixtures/catalog-commands.mjs";

const stage = "OP18-097";
const elder = "OP13-083", knight = "OP18-064", oneCost = "OP18-084", noble = "OP05-084", event = "OP05-096";
const opponent = deck("ST01-001");
function withStage({leader="OP18-060", stageId=stage, ids=[elder,knight,oneCost,noble,event], kid=false}={}) {
  const left=deck(leader,[stageId,...ids,...(kid?["OP01-051"]:[])]);
  let snapshot;
  if (kid) {
    const fixture=createCatalogRulesFixture(left,opponent,"price-targets","p1");
    while (fixture.observe().phase!=="MAIN") act(fixture,{type:"PLAYER_CHOICE",choiceId:"KEEP"});
    snapshot=fixture.snapshot();
  } else snapshot=start(left,opponent);
  const player=snapshot.state.players[0];
  giveAvailableDon(player);
  const handIds=Object.fromEntries(ids.map(id=>[id,hand(player,id)]));
  const kidId=kid?field(player,"OP01-051"):null;
  const cardInstanceId=hand(player,stageId);
  const restore=kid?hydrateRulesFixture:hydrate;
  const match=restore(snapshot);
  act(match,{type:"PLAY_CARD",cardInstanceId});
  return {match,handIds,kidId};
}
const prices=(match,id)=>{
  const c=match.observe().self.hand.find(c=>c.instanceId===id);
  return [c.cost,c.playCost];
};
const canPlay=(match,id)=>match.observe().legalActions.some(({command})=>command.type==="PLAY_CARD"&&command.cardInstanceId===id);
const withDon=(snapshot,count)=>{
  const s=structuredClone(snapshot);
  s.state.players[0].donCostArea.forEach((d,i)=>{d.state=i<count?"ACTIVE":"RESTED";});
  return hydrate(s);
};
test("Abyss Pentagram distinguishes the price paid from the cost in hand and resolves its separate On Play",()=>{
  const {match,handIds}=withStage();
  assert.deepEqual(prices(match,handIds[elder]),[4,3]);
  assert.deepEqual(prices(match,handIds[knight]),[5,4]);
  assert.deepEqual(prices(match,handIds[oneCost]),[1,1]);
  assert.deepEqual(prices(match,handIds[noble]),[3,3]);
  assert.deepEqual(prices(match,handIds[event]),[3,undefined]);
  assert.equal(match.snapshot().state.players[0].trash.length,2);
  const saved=JSON.parse(JSON.stringify(match.snapshot()));
  delete saved.errataVersion;
  assert.deepEqual(prices(hydrate(saved),handIds[elder]),[4,3]);
  const short=withDon(saved,2), id=handIds[elder];
  assert.equal(canPlay(short,id),false);
  assert.throws(()=>act(short,{type:"PLAY_CARD",cardInstanceId:id}));
  const exact=withDon(saved,3);
  assert.equal(canPlay(exact,id),true);
  act(exact,{type:"PLAY_CARD",cardInstanceId:id});
  const p=exact.snapshot().state.players[0];
  assert.equal(p.donCostArea.filter(d=>d.state==="ACTIVE").length,0);
  assert.ok(p.characters.some(c=>c?.cardId===elder));
  assert.equal(p.hand.some(c=>c.instanceId===id),false);
});
test("Abyss Pentagram requires the Celestial Dragons leader",()=>{
  const {match,handIds}=withStage({leader:"ST14-001",ids:[elder,oneCost,noble]});
  assert.deepEqual(prices(match,handIds[elder]),[4,4]);
});
test("Mary Geoise uses the same play-price rule and charges the full cost for a Celestial Dragons Event",()=>{
  const {match,handIds}=withStage({stageId:"OP05-097",ids:[elder,noble,event]});
  assert.deepEqual(prices(match,handIds[noble]),[3,2]);
  const limited=withDon(match.snapshot(),2);
  assert.equal(canPlay(limited,handIds[noble]),true);
  assert.equal(canPlay(limited,handIds[event]),false);
  assert.throws(()=>act(limited,{type:"PLAY_CARD",cardInstanceId:handIds[event]}));
});
test("Kid's independent play-from-hand effect still checks a Character's real cost through the normal selection prompt",()=>{
  const {match,handIds,kidId}=withStage({kid:true,ids:[elder,noble]});
  const activation=match.observe().legalActions.find(({command})=>command.type==="ACTIVATE_EFFECT"&&Object.values(command).includes(kidId));
  assert.ok(activation);
  act(match,activation.command);
  if(match.observe().phase==="OPTIONAL_EFFECT")act(match,{type:"PLAYER_CHOICE",choiceId:"accept"});
  const options=match.observe().legalActions.flatMap(({command})=>command.selectedInstanceIds??[]);
  assert.ok(options.includes(handIds[noble]));
  assert.equal(options.includes(handIds[elder]),false);
  assert.throws(()=>target(match,[handIds[elder]]));
  target(match,[handIds[noble]]);
  assert.ok(match.snapshot().state.players[0].characters.some(c=>c?.cardId===noble));
});
