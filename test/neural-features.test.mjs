import test from "node:test";
import assert from "node:assert/strict";
import {encodeDecision, legacyEncoderVersion, publicBattle} from "../neural-features.mjs";

function position() {
  const leader={instanceId:"me",cardNumber:"OP13-003",power:5000};
  const own={leader,board:[],stage:null,hand:[],handCount:0,lifeCount:4,deckCount:40,activeDon:2,restedDon:0};
  return {self:own,opponent:{...own,leader:{...leader,instanceId:"enemy"}},turn:2,activePlayer:"p1",turnPlayer:"p1",phase:"MAIN",
    legalActions:[{command:{type:"DECLARE_ATTACK",attackerInstanceId:"me",targetInstanceId:"enemy"}},{command:{type:"ADVANCE_PHASE"}}]};
}
test("neural features use one finite vector per offered option and ignore hidden zone identities",()=>{
  const view=position(),x=encodeDecision(view);
  assert.equal(x.length,2);assert.ok(x.every(row=>row.length===200 && row.every(Number.isFinite)));
  assert.notDeepEqual(x[0],x[1]);
  view.opponent.hand=[{instanceId:"secret",cardNumber:"OP13-065"}];
  view.opponent.deck=[{cardNumber:"secret-draw"}];view.self.life=[{cardNumber:"secret-life"}];
  assert.deepEqual(encodeDecision(view),x);
});
test("battle adapter exports only the public combat totals and combatants",()=>{
  const input={attackerPower:6000,defenderPower:5000,attackerInstanceId:"a",targetInstanceId:"b", hidden:"unused"};
  const battle=publicBattle({snapshot:()=>({state:{turn:{battle:input}}})});
  assert.deepEqual(Object.keys(battle).sort(),["attackerInstanceId","attackerPower","defenderPower","targetInstanceId"]);
});


test("v2 sees opening hand composition, effective combat power and distinct legal search orders",()=>{
  const view=position(), initial=encodeDecision(view);
  const a={instanceId:"a",cardId:"OP13-065"},b={instanceId:"b",cardId:"OP13-072"};
  view.self.hand=[a,b];
  assert.notDeepEqual(encodeDecision(view),initial);
  const battle={attackerPower:6000,defenderPower:5000,attackerInstanceId:"me",targetInstanceId:"enemy"};
  assert.notDeepEqual(encodeDecision(view,battle),encodeDecision(view,{...battle,defenderPower:8000}));
  view.prompt={cards:[a,b]};
  const base={type:"ARRANGE_TOP_CARDS",keptCardInstanceIds:[],orderedInstanceIds:["a","b"],destination:"top"};
  view.legalActions=[base,{...base,orderedInstanceIds:["b","a"]},{...base,destination:"bottom"},
    {...base,keptCardInstanceIds:["a"]}].map(command=>({command}));
  assert.equal(new Set(encodeDecision(view).map(JSON.stringify)).size,4);
  assert.equal(encodeDecision(view,{},legacyEncoderVersion)[0].length,103);
});
test("catalog fork preserves Roger inputs and distinguishes other leaders and legal card choices",()=>{
  const view=position();
  const handCard={instanceId:"hand",cardNumber:"ST01-003"};
  view.self.hand=[handCard];
  view.legalActions=[{command:{type:"PLAY_CARD",cardInstanceId:"hand"},summary:"Play from hand"}];
  const old=encodeDecision(view)[0], next=encodeDecision(view,{},"catalog-public-v1")[0];
  assert.equal(next.length,272);
  assert.deepEqual(next.slice(0,200),old);
  view.self.leader={...view.self.leader,cardNumber:"OP18-021"};
  assert.notDeepEqual(encodeDecision(view,{},"catalog-public-v1")[0].slice(200,224),next.slice(200,224));
  view.self.hand=[{...handCard,cardNumber:"ST01-006"}];
  assert.notDeepEqual(encodeDecision(view,{},"catalog-public-v1")[0].slice(224),next.slice(224));
});
