import test from "node:test";
import assert from "node:assert/strict";
import {encodeDecision, publicBattle} from "../neural-features.mjs";

function position() {
  const leader={instanceId:"me",cardNumber:"OP13-003",power:5000};
  const own={leader,board:[],stage:null,hand:[],handCount:0,lifeCount:4,deckCount:40,activeDon:2,restedDon:0};
  return {self:own,opponent:{...own,leader:{...leader,instanceId:"enemy"}},turn:2,activePlayer:"p1",turnPlayer:"p1",phase:"MAIN",
    legalActions:[{command:{type:"DECLARE_ATTACK",attackerInstanceId:"me",targetInstanceId:"enemy"}},{command:{type:"ADVANCE_PHASE"}}]};
}
test("neural features use one finite vector per offered option and ignore hidden zone identities",()=>{
  const view=position(),x=encodeDecision(view);
  assert.equal(x.length,2);assert.ok(x.every(row=>row.length===103 && row.every(Number.isFinite)));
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
