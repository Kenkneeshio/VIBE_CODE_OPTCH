import test from "node:test";
import assert from "node:assert/strict";
import {attackBudget} from "../opai-attack-budget.mjs";
function board(power,don){
 const cards=power.map((power,i)=>({instanceId:"a"+i,power}));
 const attacks=cards.map(c=>({command:{type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:"opp"}}));
 const attach=cards.map(c=>({command:{type:"ATTACH_DON",targetInstanceId:c.instanceId}}));
 return {self:{leader:cards[0],board:cards.slice(1),activeDon:don},opponent:{leader:{instanceId:"opp",power:5000},lifeCount:0},legalActions:[...attacks,...attach]};
}
test("save the last DON!! for the second attack instead of boosting an already live attacker",()=>{
 const v=board([5000,4000],1);
 assert.equal(attackBudget(v,v.legalActions[0].command).action,v.legalActions[0]);
});
test("fund the cheapest reachable attacker before swinging below power",()=>{
 const v=board([3000,4000],1);
 assert.equal(attackBudget(v,v.legalActions[0].command).action.command.targetInstanceId,"a1");
});
test("leave spare DON!!, unreachable attackers, earlier turns and effect prompts to the existing policy",()=>{
 const v=board([5000,4000],2),c=v.legalActions[0].command;
 assert.equal(attackBudget(v,c),undefined);
 v.self.activeDon=0;assert.equal(attackBudget(v,c),undefined);
 v.self.activeDon=1;v.opponent.lifeCount=2;assert.equal(attackBudget(v,c),undefined);
 v.opponent.lifeCount=0;v.prompt={};assert.equal(attackBudget(v,c),undefined);
});
