import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTeamMatch,restoreMatch} from "../team-match.mjs";
import {batchConfig,runRound} from "../developer-batch.mjs";

const lists=JSON.parse(readFileSync(new URL("../public/buddy-decks.json",import.meta.url)));
const decks=lists.map(d=>({leader:d.leader,cards:Object.fromEntries(d.text.split("\n").slice(1).map(s=>{
  const [q,id]=s.split("x");return [id,Number(q)];
}))}));
const snap=m=>structuredClone(m.snapshot());
const choose=(m,cmd)=>m.command(m.snapshot().revision,cmd);
const pick=(m,id)=>choose(m,{type:"PLAYER_CHOICE",choiceId:id});
const pass=m=>choose(m,{type:"PASS"});
const end=m=>choose(m,{type:"ADVANCE_PHASE"});
function start(){
  const m=createTeamMatch(...decks,"buddy-fixture");
  pick(m,m.observe().activePlayer==="A1"?"FIRST":"SECOND");
  for(let i=0;i<4;i++)pick(m,"KEEP");
  return m;
}
function take(p,number){
  for(const zone of [p.deck,p.life,p.hand]){
    const index=zone.findIndex(c=>c.cardNumber===number);
    if(index>=0)return zone.splice(index,1)[0];
  }
  throw Error("Missing fixture card "+number);
}
function attackFixture(blocker=false){
  const s=snap(start()),[a,b,,d]=s.state.players;
  s.state.turn.number=5;a.turns=2;
  const event=take(d,"ST01-014");d.hand.push(event);
  if(blocker)d.characters.push(take(d,"ST01-006"));
  d.total=d.ready=2;
  a.total=10;a.ready=10;a.leader.don=0;
  const m=restoreMatch(s);
  choose(m,{type:"DECLARE_ATTACK",attackerInstanceId:a.leader.instanceId,targetInstanceId:b.leader.instanceId});
  return {m,event};
}
test("Buddy opening uses one toss, four mulligans and independent first-turn resources",()=>{
  for(const first of ["A1","B1"]){
    const m=createTeamMatch(...decks,"opening");
    pick(m,m.observe().activePlayer===first?"FIRST":"SECOND");
    const order=first==="A1"?["A1","B1","A2","B2"]:["B1","A1","B2","A2"];
    for(const seat of order){assert.equal(m.observe().activePlayer,seat);pick(m,"REDRAW");}
    for(const [n,seat] of order.entries()){
      const v=m.observe();assert.equal(v.turnPlayer,seat);assert.equal(v.self.hand.length,n<2?5:6);
      assert.equal(10-v.self.donDeckCount,n<2?1:2);
      assert.equal(v.self.lifeCount,seat==="A2"?2:3);
      assert(!v.legalActions.some(a=>a.command.type==="DECLARE_ATTACK"));
      assert.deepEqual(v.players.filter(p=>p.hand).map(p=>p.seat[0]),[seat[0],seat[0]]);
      end(m);
    }
    assert.equal(m.observe().turnPlayer,first);
    assert.deepEqual(new Set(m.observe().legalActions.filter(a=>a.command.type==="DECLARE_ATTACK")
      .map(a=>a.command.targetInstanceId.split("-")[0][0])),new Set([first==="A1"?"B":"A"]));
  }
});
test("partner may block or pay a Counter Event with their own DON!!, with exact save/resume",()=>{
  const {m}=attackFixture(true);
  assert.equal(m.observe().activePlayer,"B1");pass(m);
  const block=m.observe().legalActions.find(a=>a.command.type==="DECLARE_BLOCKER");
  assert(block);m.act(m.observe().revision,block.actionId);
  assert.equal(m.observe().battle.to,block.command.blockerInstanceId);
  assert.equal(m.observe().phase,"COUNTER_STEP");
  const noBlock=attackFixture(),n=noBlock.m;
  pass(n);pass(n);pass(n);
  const before=n.observe(),command={type:"USE_COUNTER_EVENT",cardInstanceId:noBlock.event.instanceId,counterTargetInstanceId:"B1-L"};
  const resumed=restoreMatch(snap(n));choose(n,command);choose(resumed,command);
  assert.deepEqual(resumed.observe(),n.observe());
  assert.equal(n.observe().players[3].activeDon,before.players[3].activeDon-1);
  assert.equal(n.observe().players[1].activeDon,before.players[1].activeDon);
  assert.equal(n.observe().players[1].leader.power,before.players[1].leader.power+3000);
  assert.throws(()=>resumed.command(before.revision,command),/Stale/);
  pass(n);pass(n);
  assert.equal(n.observe().phase,"MAIN");
  assert.equal(n.observe().players[1].lifeCount,before.players[1].lifeCount);
});
test("damage and deck-out use both teammates, and concede settles the entire match",()=>{
  for(const partnerLife of [0,1]){
    const s=snap(attackFixture().m);
    s.state.players[1].life=[];s.state.players[3].life.length=partnerLife;
    const m=restoreMatch(s);
    for(let i=0;i<4;i++)pass(m);
    assert.equal(m.observe().winner,partnerLife?null:"Team A");
  }
  const s=snap(start());s.state.players[1].deck=[];s.state.players[3].deck=[];
  const m=restoreMatch(s);end(m);assert.equal(m.observe().winner,"Team A");
  const n=start();choose(n,{type:"CONCEDE"});assert.equal(n.observe().winner,"Team B");
});
test("Okiku can rest a different opponent's Character than the declared target",()=>{
  const s=snap(start()),[,b,a,d]=s.state.players;
  s.state.actor=s.state.turn.index=2;s.state.turn.number=7;a.turns=2;
  const okiku=take(a,"OP01-035");okiku.don=1;a.characters.push(okiku);
  const other=take(d,"ST01-006");d.characters.push(other);
  const m=restoreMatch(s);
  choose(m,{type:"DECLARE_ATTACK",attackerInstanceId:okiku.instanceId,targetInstanceId:b.leader.instanceId});
  pick(m,other.instanceId);
  assert.equal(m.observe().players[3].board[0].rested,true);
  assert.equal(m.observe().battle.to,"B1-L");
});
test("a developer batch records four seats and one reproducible match result",async()=>{
  const cfg=batchConfig({format:"2v2",first:"coin",rounds:1,seed:"buddy-dev",
    seats:lists.map(d=>({...d,version:"buddy-v1"}))});
  const moves=[];const r=await runRound(cfg,1,row=>moves.push(row));
  assert.match(r.winner,/^Team [AB]$/);assert.equal(r.tables.length,1);
  assert.equal(r.tables[0].board.length,4);
  assert.equal(new Set(moves.map(x=>x.actor)).size,4);
});
