import test from "node:test";
import assert from "node:assert/strict";
import {cardGoalMove} from "../opai-card-goals.mjs";
const action=(type,fields)=>({command:{type,...fields}});
function position(id){
 return {self:{leader:{cardNumber:id,instanceId:"own",don:2,power:5000},board:[],hand:[],activeDon:1,restedDon:0,lifeCount:2},opponent:{leader:{instanceId:"foe",power:5000},board:[],lifeCount:2},legalActions:[]};
}
test("Water Seven Luffy invests the third DON!! only when its attack is available and the threshold is reachable",()=>{
 const v=position("OP18-022"),attack=action("DECLARE_ATTACK",{attackerInstanceId:"own",targetInstanceId:"foe"}),attach=action("ATTACH_DON",{targetInstanceId:"own"});
 v.legalActions=[attack,attach];
 assert.equal(cardGoalMove(v,attack.command).action,attach);
 v.self.activeDon=0;assert.equal(cardGoalMove(v,attack.command),undefined);
 v.self.activeDon=1;v.legalActions=[attach];assert.equal(cardGoalMove(v,attach.command),undefined);
 v.legalActions=[attack,attach];v.opponent.lifeCount=0;assert.equal(cardGoalMove(v,attack.command),undefined);
});
test("OPAI can attack the Leader instead of giving opposing Jabra a K.O. payout",()=>{
 const v=position("OP18-021");
 v.opponent.board=[{cardNumber:"OP18-103",instanceId:"jabra"}];
 const jabra=action("DECLARE_ATTACK",{attackerInstanceId:"own",targetInstanceId:"jabra"});
 const leader=action("DECLARE_ATTACK",{attackerInstanceId:"own",targetInstanceId:"foe"});
 v.legalActions=[jabra,leader];assert.equal(cardGoalMove(v,jabra.command).action,leader);
 v.legalActions=[jabra];assert.equal(cardGoalMove(v,jabra.command),undefined);
});
test("Nami keeps a DON!! for the defensive Leader ability when she has a hand to pay its cost",()=>{
 const v=position("OP11-041"),end=action("ADVANCE_PHASE",{}),attach=action("ATTACH_DON",{targetInstanceId:"own"});
 v.self.leader.don=0;v.self.handCount=1;v.legalActions=[end,attach];
 assert.equal(cardGoalMove(v,end.command).action,attach);
 v.self.handCount=0;assert.equal(cardGoalMove(v,end.command),undefined);
});
test("Zoro & Sanji sequences a Character attack only with a separate eligible bounce cost",()=>{
 const v=position("ST12-001");v.self.leader.don=1;
 const attacker={cardNumber:"ST12-003",instanceId:"attacker",power:6000,cost:3};
 const cost={cardNumber:"OP12-034",instanceId:"other",power:1000,cost:2};
 const leader=action("DECLARE_ATTACK",{attackerInstanceId:"own",targetInstanceId:"foe"});
 const attack=action("DECLARE_ATTACK",{attackerInstanceId:"attacker",targetInstanceId:"foe"});
 v.legalActions=[leader,attack];v.self.board=[attacker,cost];assert.equal(cardGoalMove(v,leader.command).action,attack);
 cost.cost=1;assert.equal(cardGoalMove(v,leader.command),undefined);
});
test("Water Seven compares two attacks against the skipped refresh and an end-turn ready",async()=>{
  const {waterSevenLine}=await import("../opai-card-goals.mjs");
  const v=position("OP18-022"),attach=action("ATTACH_DON",{targetInstanceId:"own"}),swing=action("DECLARE_ATTACK",{attackerInstanceId:"own",targetInstanceId:"foe"});
  v.legalActions=[swing,attach];v.opponent.leader.power=6000;
  assert.equal(waterSevenLine(v,false).action,attach);
  v.opponent.leader.power=7000;assert.equal(waterSevenLine(v,false),undefined);
  v.opponent.leader.power=5000;v.opponent.lifeCount=4;v.self.lifeCount=1;
  assert.equal(waterSevenLine(v,false),undefined);
  v.self.board.push({cardNumber:"OP18-036"});
  assert.equal(waterSevenLine(v,false).action,attach);
  assert.equal(waterSevenLine(v,true),undefined);
});
