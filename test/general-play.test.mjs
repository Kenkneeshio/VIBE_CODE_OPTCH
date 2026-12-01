import test from "node:test";
import assert from "node:assert/strict";
import {generalDecision,describeDeck} from "../public/general-play.mjs";
const option=command=>({command});
test("a reachable enemy engine takes priority over an unreachable target and a K.O. trigger",()=>{
  const player={instanceId:"a",power:5000};
  const enemy={leader:{instanceId:"l",power:5000},lifeCount:3,board:[
    {instanceId:"big",power:8000},{instanceId:"engine",cardNumber:"E",power:5000},
    {instanceId:"trap",power:1000,effect:"[On K.O.] Draw a card."}]};
  const actions=["big","trap","l","engine"].map(id=>option({type:"DECLARE_ATTACK",attackerInstanceId:"a",targetInstanceId:id}));
  const view={self:{leader:player,board:[]},opponent:enemy,legalActions:actions};
  const profile={partners:new Set(["E"]),blockers:new Set()};
  assert.equal(generalDecision(view,null,actions[0].command,null,profile).action,actions[3]);
  enemy.lifeCount=0;
  assert.equal(generalDecision(view,null,actions[0].command,null,profile).action,actions[2]);
});
test("equal counters preserve the combo piece",()=>{
  const hand=["partner","other"].map(id=>({instanceId:id,cardNumber:id,counter:1000}));
  const actions=hand.map(c=>option({type:"USE_COUNTER",counterTargetInstanceId:"leader",cardInstanceId:c.instanceId}));
  const result=generalDecision({self:{hand},battleStep:"COUNTER_STEP",legalActions:actions},
    {attackerPower:5000,defenderPower:5000,targetInstanceId:"leader"},actions[0].command,{partners:new Set(["partner"])});
  assert.equal(result.action,actions[1]);
});
test("blocker counterplay appears as one readable instruction",()=>{
  const p={partners:new Set(),blockers:new Set(["C"]),punishKO:new Set(),goals:[],printedCombos:[],traitCombos:[]};
  assert.equal(describeDeck({cards:{C:4}},{C:{}},p).counterplay.length,1);
});
