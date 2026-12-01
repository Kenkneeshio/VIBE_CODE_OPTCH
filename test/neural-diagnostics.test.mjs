import test from "node:test";
import assert from "node:assert/strict";
import {encodeDecision} from "../neural-features.mjs";
import {summarizeRow} from "../scripts/neural-diagnostics.mjs";
const l=(id,power)=>({instanceId:id,cardNumber:"OP13-003",power});
for(const version of ["roger-public-v1","roger-public-v2"]){
  test("diagnostic decodes attack and counter opportunities in "+version,()=>{
    const side={leader:l("me",6000),board:[],hand:[],lifeCount:3,handCount:2};
    const view={self:side,opponent:{...side,leader:l("foe",5000)},turn:9,phase:"MAIN",activePlayer:"p1",turnPlayer:"p1"};
    const row=(cmds,battle)=>({played:0,teacherChosen:1,features:encodeDecision({...view,legalActions:cmds.map(command=>({command}))},battle,version)});
    let r=summarizeRow(row([{type:"ADVANCE_PHASE"},{type:"DECLARE_ATTACK",attackerInstanceId:"me",targetInstanceId:"foe"}],{}));
    assert.equal(r.passesWithAttack,true);assert.equal(r.turn,9);assert.equal(r.teacher,"DECLARE_ATTACK");
    side.hand=["a","b"].map((id,i)=>({instanceId:id,counter:1000+1000*i,cardNumber:"OP13-071"}));
    const counters=side.hand.map(c=>({type:"USE_COUNTER",cardInstanceId:c.instanceId,counterTargetInstanceId:"me"}));
    r=summarizeRow(row(counters,{attackerInstanceId:"foe",targetInstanceId:"me",attackerPower:6000,defenderPower:5000}));
    assert.equal(r.symbol,true);assert.equal(r.shortWithAlternative,true);assert.equal(r.wrongTarget,false);assert.equal(r.alreadyMisses,false);
    side.lifeCount=0;
    const danger=summarizeRow({...row([{type:"PASS"},...counters],{attackerInstanceId:"foe",targetInstanceId:"me",attackerPower:6000,defenderPower:5000}),phase:"COUNTER_STEP"});
    assert.equal(danger.declinedLethal,true);
  });
}
