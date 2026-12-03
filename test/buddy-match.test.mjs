import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTeamMatch,restoreMatch} from "../team-match.mjs";
import {checkBuddyDeck,supportsBuddyCard} from "../buddy-match.mjs";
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
    const initial=m.observe();
    assert.equal(initial.firstPlayer,null);
    assert.equal(initial.turnPlayer,null);
    assert(initial.players.every(p=>p.deckCount===50 && p.handCount===0));
    pick(m,m.observe().activePlayer===first?"FIRST":"SECOND");
    const order=first==="A1"?["A1","B1","A2","B2"]:["B1","A1","B2","A2"];
    for(const seat of order){
      const v=m.observe();
      assert.equal(v.firstPlayer,first);assert.equal(v.turnPlayer,null);assert.equal(v.activePlayer,seat);
      assert.equal(v.self.hand.length,5);pick(m,"REDRAW");
    }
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
  assert.equal(m.observe().battleStep,"COUNTER_STEP");
  assert.equal(m.observe().firstPlayer,"A1");
  assert.equal(m.observe().turnPlayer,"A1");
  assert.equal(m.observe().decisionPlayer,"B2");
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

test("a saved opening choice conceals old pre-dealt hands and deals each card once",()=>{
  const game=createTeamMatch(...decks,"legacy-opening");
  const legacy=snap(game);
  for(const p of legacy.state.players)p.hand=p.deck.splice(0,5);
  legacy.state.first=legacy.state.actor;
  const resumed=restoreMatch(legacy);
  assert.deepEqual(resumed.observe(),game.observe());
  pick(game,"SECOND");pick(resumed,"SECOND");
  assert.deepEqual(resumed.snapshot(),game.snapshot());
});

test("Life is stacked in reverse draw order after all opening decisions",()=>{
  const m=createTeamMatch(...decks,"life-order");
  pick(m,"FIRST");
  const expected=m.snapshot().state.players.map((p,i)=>
    p.deck.slice(0,i===2?2:3).reverse().map(c=>c.instanceId));
  for(let n=0;n<4;n++)pick(m,"KEEP");
  assert.deepEqual(m.snapshot().state.players.map(p=>p.life.map(c=>c.instanceId)),expected);
});

test("the public turn log marks the actual phases, skipped opening draws and deck-out timing",()=>{
  const m=start();end(m);end(m);
  const events=m.snapshot().state.eventLog;
  for(const n of [1,2,3]){
    const turn=events.filter(e=>e.turn===n);
    assert(turn.every(e=>e.playerIndex===n-1));
    assert.equal(turn.some(e=>e.type==="CARD_DRAWN"),n===3);
    assert.deepEqual(turn.filter(e=>e.type==="PHASE_CHANGED").map(e=>e.payload.to),
      n===3?["REFRESH","DRAW","DON","MAIN"]:["REFRESH","DRAW","DON","MAIN","END"]);
  }
  const s=snap(m);
  s.state.players[3].deck.length=1;s.state.players[1].deck=[];
  const exhausted=restoreMatch(s);end(exhausted);
  assert.equal(exhausted.observe().winner,"Team A");
  assert.equal(exhausted.observe().decisionPlayer,null);
  assert.deepEqual(exhausted.snapshot().state.eventLog.filter(e=>e.turn===4&&e.type==="PHASE_CHANGED").map(e=>e.payload.to),["REFRESH","DRAW"]);
});

// Bandai OP13 Q&A, OP13-003: assignment depends on already having DON!!.
test("Roger receives no attachment from an empty field and one from a later DON!! phase",()=>{
  const m=start();
  assert.equal(m.observe().self.leader.don,0);
  assert.equal(m.observe().self.activeDon,1);
  assert.equal(m.observe().self.leader.power,5000);
  for(let n=0;n<4;n++)end(m);
  assert.equal(m.observe().self.leader.don,1);
  assert.equal(m.observe().self.activeDon,2);
  assert.equal(m.observe().self.leader.power,6000);
  const full=snap(m);
  const roger=full.state.players[0];roger.total=10;
  const capped=restoreMatch(full);
  for(let n=0;n<4;n++)end(capped);
  assert.equal(capped.observe().self.leader.don,0);
  assert.equal(capped.observe().self.activeDon,10);
  assert.equal(capped.observe().self.leader.power,7000);
});

test("Buddy rejects extra or conditional text on a Blocker and leaves no illegal choices in the opening menu",()=>{
  for(const id of ["ST01-006","OP01-025","OP01-035"])assert.equal(supportsBuddyCard(id),true);
  for(const id of ["EB01-006","EB03-018","UNKNOWN"]){
    assert.equal(supportsBuddyCard(id),false);
    const cards={...decks[0].cards};delete cards["ST01-006"];cards[id]=4;
    assert.throws(()=>checkBuddyDeck({...decks[0],cards}),/not yet supported/);
  }
  const m=start(),before=snap(m);
  for(const command of [
    {type:"DECLARE_ATTACK",attackerInstanceId:"A1-L",targetInstanceId:"B1-L"},
    {type:"ATTACH_DON",count:1,targetInstanceId:"A2-L"},
    {type:"ATTACH_DON",count:2,targetInstanceId:"A1-L"},
    {type:"PLAYER_CHOICE",choiceId:"REDRAW"},
    {type:"PASS"},{type:"CONCEDE",seat:"B1"}
  ])assert.throws(()=>choose(m,command),/not legal/);
  assert.deepEqual(m.snapshot(),before);
});

test("Franky's Stage counter applies in its owner's hand, pays once and expires after battle",()=>{
  const saved=snap(start()),[attacker,,franky,defender]=saved.state.players;
  saved.state.actor=saved.state.turn.index=3;saved.state.turn.number=8;defender.turns=2;
  const ark=take(franky,"OP06-041");franky.hand.push(ark);
  const m=restoreMatch(saved);
  choose(m,{type:"DECLARE_ATTACK",attackerInstanceId:defender.leader.instanceId,targetInstanceId:attacker.leader.instanceId});
  pass(m);pass(m);pass(m);
  const before=m.observe();
  assert.equal(before.activePlayer,"A2");assert.equal(before.self.hand.find(c=>c.instanceId===ark.instanceId).counter,3000);
  choose(m,{type:"USE_COUNTER",cardInstanceId:ark.instanceId,counterTargetInstanceId:attacker.leader.instanceId});
  const after=m.observe();
  assert.equal(after.players[0].leader.battlePower,before.players[0].leader.power+3000);
  assert.equal(after.players[2].trash.at(-1).counter,0);
  pass(m);pass(m);
  assert.equal(m.observe().players[0].leader.power,before.players[0].leader.power);
  assert.equal(m.observe().players[0].leader.battlePower,undefined);
});
test("a developer batch records four seats and one reproducible match result",async()=>{
  const cfg=batchConfig({format:"2v2",first:"coin",rounds:1,seed:"buddy-dev",
    seats:lists.map(d=>({...d,version:"buddy-v1"}))});
  const moves=[];const r=await runRound(cfg,1,row=>moves.push(row));
  assert.match(r.winner,/^Team [AB]$/);assert.equal(r.tables.length,1);
  assert.equal(r.tables[0].board.length,4);
  assert.equal(new Set(moves.map(x=>x.actor)).size,4);
});
