import test from "node:test";
import assert from "node:assert/strict";
import {rogerDefense,rogerMirrorMove} from "../opai-roger-mirror.mjs";
const card=(cardNumber,counter=0,cost=0)=>({cardNumber,counter,cost,instanceId:cardNumber});
test("Roger counts the Leader-only Event, DON!! and the card paid for Divine Departure",()=>{
 const guard=card("OP13-075",0,1),divine=card("OP13-076"),premium=card("body",2000);
 assert.equal(rogerDefense([guard,guard],1),3000);
 assert.equal(rogerDefense([divine],0),0);
 assert.equal(rogerDefense([divine,premium],0),3000);
 assert.equal(rogerDefense([divine,guard,premium],1),6000);
 assert.equal(rogerDefense([divine,guard,premium],0),5000);
});
test("Roger chooses a payable ramp body and preserves a defensive DON!! when low on Life",()=>{
 const buggy=card("OP13-072",1000,2),yamato=card("OP17-074",1000,5),guard=card("OP13-075",0,1);
 const plays=[buggy,yamato].map(c=>({command:{type:"PLAY_CARD",cardInstanceId:c.instanceId}})),end={type:"ADVANCE_PHASE"};
 const leader={cardNumber:"OP13-003",don:1},v={self:{leader,board:[],hand:[buggy,yamato,guard],lifeCount:1,
   activeDon:5,donDeckCount:4},opponent:{leader,lifeCount:4,board:[]},legalActions:plays};
 assert.equal(rogerMirrorMove(v,end,null).action,plays[0]);
 v.self.lifeCount=4;assert.equal(rogerMirrorMove(v,end,null).action,plays[1]);
 v.opponent.leader={cardNumber:"OP18-021"};assert.equal(rogerMirrorMove(v,end,null),undefined);
});
test("the fork develops a two-turn Leader boost before swinging and handles unmodeled Events conservatively",()=>{
  const buff=card("EB04-007",0,7),own={cardNumber:"OP13-003",instanceId:"a",don:2},foe={cardNumber:"OP13-003",instanceId:"b"};
  const swing={command:{type:"DECLARE_ATTACK",attackerInstanceId:"a",targetInstanceId:"b"}},play={command:{type:"PLAY_CARD",cardInstanceId:buff.instanceId}};
  const v={self:{leader:own,lifeCount:1,board:[],hand:[buff],activeDon:7,donDeckCount:0},opponent:{leader:foe,board:[],lifeCount:3},legalActions:[swing,play]};
  assert.equal(rogerMirrorMove(v,swing.command,null).action,play);
  assert.equal(rogerDefense([{...card("other"),effect:"[Counter] Rest the attacker."}],1),undefined);
});
