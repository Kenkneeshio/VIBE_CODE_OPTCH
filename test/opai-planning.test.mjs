import test from "node:test";
import assert from "node:assert/strict";
import {expandTargets} from "../opai-prompt-options.mjs";
import {planCounters} from "../opai-counter-plan.mjs";
import {planPressure} from "../opai-pressure-plan.mjs";
import {promptPreference} from "../opai-prompt-policy.mjs";

test("ordinary pairs are complete with original choices first and no duplicates",()=>{
 const prompt={validTargets:["a","b","c","d"],countMin:2,countMax:2};
 assert.deepEqual(expandTargets(prompt,[["a","b"]]),[["a","b"],["a","c"],["a","d"],["b","c"],["b","d"],["c","d"]]);
 assert.deepEqual(expandTargets({...prompt,aggregateConstraint:{value:3}},[["a","c"]]),[["a","c"]]);
});
test("large optional target sets stay within the display budget",()=>{
 const ids=Array.from({length:40},(_,i)=>String(i));
 const options=expandTargets({validTargets:ids,countMin:0,countMax:20},[[]]);
 assert.equal(options.length,256);assert.deepEqual(options[0],[]);
});
const action=command=>({command});
test("at equal card count, save the stronger Counter and preserve unique cards",()=>{
 const hand=[["one",2000,"A"],["two",2000,"B"],["three",1000,"C"],["four",1000,"C"]]
 .map(([instanceId,counter,cardNumber])=>({instanceId,counter,cardNumber}));
 const v={self:{hand},battleStep:"COUNTER_STEP",legalActions:hand.map(c=>action({type:"USE_COUNTER",cardInstanceId:c.instanceId,counterTargetInstanceId:"leader"}))};
 const result=planCounters(v,{targetInstanceId:"leader",attackerPower:7000,defenderPower:5000},v.legalActions[0].command);
 assert.match(result.goal,/2 Character Counter\(s\) totaling 3000/);
 assert.equal(planCounters(v,{targetInstanceId:"leader",attackerPower:11000,defenderPower:5000},v.legalActions[0].command),undefined);
});
test("the pressure plan spends the last DON!! on a second live attacker and respects Character targeting",()=>{
 const leader={instanceId:"a",power:5000},weak={instanceId:"b",power:4000},opp={instanceId:"enemy",power:5000};
 const attacks=[leader,weak].map(c=>action({type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:"enemy"}));
 const attach=[leader,weak].map(c=>action({type:"ATTACH_DON",targetInstanceId:c.instanceId}));
 const v={self:{leader,board:[weak],activeDon:1},opponent:{leader:opp,lifeCount:1},legalActions:[...attacks,...attach]};
 const result=planPressure(v,attach[0].command);
 assert.equal(result.action,attacks[0]);assert.match(result.goal,/2 live Leader attacks/);
 assert.equal(planPressure(v,{...attacks[0].command,targetInstanceId:"character"}),undefined);
 assert.deepEqual(planPressure(structuredClone(v),attach[0].command),result);
});
test("an unrevealed card cannot influence prompt ranking by hidden identity",()=>{
 const v={prompt:{cards:[{instanceId:"blind",zone:"LIFE"}]},self:{leader:{},board:[],hand:[]},opponent:{leader:{},board:[]},
 legalActions:[action({type:"SELECT_TARGET",selectedInstanceIds:[]}),action({type:"SELECT_TARGET",selectedInstanceIds:["blind"]})]};
 assert.equal(promptPreference(v,{SECRET:{power:9000}},{"SELECT_TARGET|card=SECRET":500}),undefined);
});
test("slot-restricted effects generate distinct eligible assignments and respect optional minima",async()=>{
  const {slotSelections}=await import("../opai-prompt-options.mjs");
  const prompt={countMin:2,countMax:2,validTargets:["onlyB","shared","onlyA"],dualTargets:{slots:[
    {countMin:1,countMax:1,validIds:["shared","onlyA"]},{countMin:1,countMax:1,validIds:["onlyB","shared"]}]}};
  const pairs=[...slotSelections(prompt)];
  assert.deepEqual(pairs,[["shared","onlyB"],["onlyA","onlyB"],["onlyA","shared"]]);
  const optional={...prompt,countMin:0,dualTargets:{slots:prompt.dualTargets.slots.map(s=>({...s,countMin:0}))}};
  assert.ok([...slotSelections(optional)].some(g=>g.length===0));
  const overlap={...prompt,countMin:1,validTargets:["shared"],dualTargets:{slots:prompt.dualTargets.slots.map(s=>({...s,validIds:["shared"]}))}};
  assert.deepEqual([...slotSelections(overlap)],[["shared"]]);
});
test("visible blocker changes the selected attack sequence and hidden hand IDs cannot influence it",async()=>{
  const {compareBattleReplies}=await import("../opai-battle-replies.mjs");
  const units=[{instanceId:"strong",power:7000},{instanceId:"weak",power:5000}];
  const view={self:{leader:units[0],board:units.slice(1)},opponent:{leader:{instanceId:"enemy",power:5000},
    handCount:0,lifeCount:1,board:[]},legalActions:units.map(c=>({command:{type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:"enemy"}}))};
  const proposed=view.legalActions[0].command;
  const initial=compareBattleReplies(view,proposed);
  assert.equal(initial.action.command.attackerInstanceId,"weak");assert.ok(initial.nodes<100);
  view.opponent.hand=[{cardNumber:"private"}];
  assert.deepEqual(compareBattleReplies(view,proposed),initial);
  view.opponent.board=[{power:6000,effect:"[Blocker]",rested:false}];
  assert.equal(compareBattleReplies(view,proposed),undefined);
  view.opponent.board[0].rested=true;
  assert.deepEqual(compareBattleReplies(view,proposed),initial);
});
