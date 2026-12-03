import test from "node:test";
import assert from "node:assert/strict";
import {hydrate} from "../catalog-game.mjs";
import {act, cards, deck, field, giveAvailableDon, hand, pass, start, target} from "./fixtures/catalog-commands.mjs";

const red = deck("ST01-001", ["EB01-005", "OP01-023", "EB02-004", "OP01-028"]);
function declare(m, from, to) {
  act(m, {type:"DECLARE_ATTACK", attackerInstanceId:from, targetInstanceId:to});
}
function play(m, cardInstanceId) {act(m, {type:"PLAY_CARD", cardInstanceId});}
function accept(m) {act(m, {type:"PLAYER_CHOICE", choiceId:"accept"});}
function checkOptional(m, phrase) {
  const v=m.observe();
  assert.equal(v.phase,"OPTIONAL_EFFECT");
  assert.deepEqual(v.legalActions.map(x=>x.summary),["Activate effect","Decline"]);
  assert.ok(JSON.stringify(v.prompt).includes(phrase), JSON.stringify(v.prompt));
}
function defendWith(leader, id, extras=[]) {
  const s=start(red,deck(leader,[id,...extras]),"p2"), p=s.state.players[1];
  giveAvailableDon(p);
  const source=hand(p,id), m=hydrate(s);
  play(m,source);
  const snapshot=m.snapshot();
  snapshot.state.turn.number=4;
  snapshot.state.turn.activePlayerIndex=0;
  const [a,b]=snapshot.state.players;
  return {s:snapshot,a,b,source:b.characters.find(c=>c?.cardId===id).instanceId};
}
function attackFrom(source, actor="slash") {
  const {s,a,b}=source;
  const from=actor==="leader"?a.leader.instanceId:field(a,actor==="slash"?"EB01-005":"OP01-023");
  const m=hydrate(s);
  declare(m,from,b.leader.instanceId);
  return m;
}
const power=(m, instance)=>[m.observe().self,m.observe().opponent].flatMap(p=>p.board)
  .find(c=>c.instanceId===instance)?.power;

test("Shu responds to an opposing Character attack and tests that attacker's Slash attribute before gaining battle power",()=>{
  for(const actor of ["slash","other","leader"]){
    const source=defendWith("ST06-001","OP11-088"), m=attackFrom(source,actor);
    if(actor==="leader"){
      assert.equal(m.observe().phase,"BLOCK_STEP");
      assert.equal(power(m,source.source),5000);
      continue;
    }
    checkOptional(m,"If that Character");
    const decline=hydrate(structuredClone(m.snapshot()));
    pass(decline);
    assert.equal(power(decline,source.source),5000);
    accept(m);
    assert.equal(m.observe().phase,"BLOCK_STEP");
    assert.equal(power(m,source.source),actor==="slash"?10000:5000);
    assert.deepEqual(m.snapshot().state.turn.oncePerTurnUsed.slash_attacker_buff,[source.source]);
  }
});

test("Koala draws only when its own Leader attacks the opposing Leader with two qualifying Characters",()=>{
  const koala=deck("OP12-081",["OP12-082"]);
  for(const [actor,recipient,count,expected] of [["leader","leader",2,1],["leader","character",2,0],
    ["character","leader",2,0],["leader","leader",1,0]]){
    const s=start(koala,red), [a,b]=s.state.players;
    for(let i=0;i<count;i++)field(a,"OP12-082");
    const targetId=recipient==="leader"?b.leader.instanceId:field(b,"OP01-023",true);
    s.state.turn.number=4;
    const m=hydrate(s), before=a.hand.length;
    declare(m,actor==="leader"?a.leader.instanceId:a.characters[0].instanceId,targetId);
    assert.equal(m.snapshot().state.players[0].hand.length,before+expected);
  }
});

test("Koala may keep its once-per-turn optional Life effect for a later opposing Character play",()=>{
  const s=start(red,deck("OP12-081")), [a,b]=s.state.players;
  giveAvailableDon(a);
  const small=hand(a,"OP01-023"), large1=hand(a,"EB02-004"), large2=hand(a,"EB02-004");
  const m=hydrate(s);play(m,small);
  assert.equal(m.observe().phase,"MAIN");
  const next=m.snapshot();
  for(const don of next.state.players[0].donCostArea)don.state="ACTIVE";
  const first=hydrate(next);play(first,large1);
  checkOptional(first,"base cost of 8 or more");pass(first);
  const again=first.snapshot();
  for(const don of again.state.players[0].donCostArea)don.state="ACTIVE";
  const second=hydrate(again);play(second,large2);
  checkOptional(second,"adds 1 card");accept(second);
  assert.equal(second.snapshot().state.players[0].life.length,a.life.length-1);
  assert.equal(second.snapshot().state.players[1].life.length,b.life.length);
});

test("Shanks can decline the first attack and use the power reduction on the second attack",()=>{
  const s=start(red,deck("OP09-001")), [a,b]=s.state.players;
  const slash=field(a,"EB01-005"),other=field(a,"OP01-023");
  s.state.turn.number=4;
  const m=hydrate(s);declare(m,slash,b.leader.instanceId);
  checkOptional(m,"Give up to 1");pass(m);
  pass(m);pass(m);
  assert.equal(m.observe().phase,"MAIN");
  declare(m,other,b.leader.instanceId);
  checkOptional(m,"Give up to 1");accept(m);target(m,[other]);
  assert.equal(power(m,other),cards["OP01-023"].power-1000);
});

test("Ichiji can decline without milling, or activate, choose no boost and still mill two",()=>{
  const source=defendWith("OP01-060","OP11-043"), m=attackFrom(source);
  checkOptional(m,"trash 2");
  const before=m.snapshot().state.players[1].deck.length;
  const decline=hydrate(structuredClone(m.snapshot()));pass(decline);
  assert.equal(decline.snapshot().state.players[1].deck.length,before);
  accept(m);target(m,[]);
  assert.equal(m.snapshot().state.players[1].deck.length,before-2);
});

test("Ratchet allows a zero-card discard and requires the player to choose a power recipient after discarding FILM cards",()=>{
  const source=defendWith("ST01-001","OP06-014",["EB03-002"]);
  const film1=hand(source.b,"EB03-002"),film2=hand(source.b,"EB03-002");
  const m=attackFrom(source);
  checkOptional(m,"FILM");
  accept(m);
  const zero=hydrate(structuredClone(m.snapshot()));target(zero,[]);
  assert.equal(zero.observe().phase,"BLOCK_STEP");
  target(m,[film1,film2]);
  assert.equal(m.observe().phase,"SELECT_TARGET");
  assert.throws(()=>target(m,[]));
  assert.deepEqual(new Set(m.observe().legalActions.map(x=>x.command.selectedInstanceIds.join())),
    new Set([source.source,source.b.leader.instanceId]));
  target(m,[source.b.leader.instanceId]);
  assert.equal(m.observe().self.leader.power,7000);
});

test("Ripper and Anana's colored type requirement counts Characters and excludes their Leaders",()=>{
  for(const [leader,id,friend] of [["OP11-062","OP11-065","OP11-068"],["ST06-001","OP11-096","OP02-097"]]){
    for(const other of [false,true]){
      const source=defendWith(leader,id,[friend]);
      if(other)field(source.b,friend);
      const m=attackFrom(source);
      if (leader==="OP11-062") {checkOptional(m,"DON!!");pass(m);}
      assert.equal(m.observe().phase,"BLOCK_STEP");
      const cmds=m.observe().legalActions.map(r=>r.command);
      assert.equal(cmds.some(c=>c.type==="DECLARE_BLOCKER"&&c.blockerInstanceId===source.source),other,JSON.stringify(cmds));
    }
  }
});

test("Camie can decline the first opposing Counter Event without losing Life, or activate to trash one Life from each top",()=>{
  const s=start(deck("ST07-001",["OP11-102"]),red),[a,b]=s.state.players;
  giveAvailableDon(a);giveAvailableDon(b);
  const id=hand(a,"OP11-102"),event=hand(b,"OP01-028");
  s.state.turn.number=4;
  const m=hydrate(s);play(m,id);
  declare(m,a.leader.instanceId,b.leader.instanceId);pass(m);
  act(m,{type:"USE_COUNTER_EVENT",cardInstanceId:event,counterTargetInstanceId:b.leader.instanceId});
  if(m.observe().phase==="SELECT_TARGET")target(m,[]);
  checkOptional(m,"opponent activates an Event");
  const original=m.snapshot(), decline=hydrate(structuredClone(original));pass(decline);
  assert.deepEqual(decline.snapshot().state.players.map(p=>p.life.length),original.state.players.map(p=>p.life.length));
  accept(m);
  assert.deepEqual(m.snapshot().state.players.map(p=>p.life.length),original.state.players.map(p=>p.life.length-1));
  for(const [i,p] of m.snapshot().state.players.entries()){
    const before=original.state.players[i];
    assert.deepEqual(p.life.map(c=>c.instanceId),before.life.slice(1).map(c=>c.instanceId));
    const top=before.life[0].cardId;
    assert.equal(p.trash.filter(c=>c.cardId===top).length, before.trash.filter(c=>c.cardId===top).length+1);
  }
});

test("Basil Hawkins must rest one active opposing Character to replace removal",()=>{
  const s=start(deck("OP01-060",["ST03-015","EB01-025"]),deck("ST02-001",["OP07-029"]),"p2");
  const [a,b]=s.state.players;giveAvailableDon(a);giveAvailableDon(b);
  const hawkins=hand(b,"OP07-029"),removal=hand(a,"ST03-015");
  const active=field(a,"EB01-025"),second=field(a,"EB01-025"),rested=field(a,"EB01-025",true);
  const setup=hydrate(s);play(setup,hawkins);
  const next=setup.snapshot(), source=next.state.players[1].characters[0].instanceId;
  next.state.turn.activePlayerIndex=0;next.state.turn.number=4;
  const m=hydrate(next);play(m,removal);target(m,[source]);
  checkOptional(m,"rest 1");accept(m);
  assert.deepEqual(new Set(m.observe().legalActions.map(x=>x.command.selectedInstanceIds.join())),new Set([active,second]));
  assert.throws(()=>target(m,[rested]));assert.throws(()=>target(m,[]));
  target(m,[second]);
  assert.equal(m.snapshot().state.players[1].characters[0].instanceId,source);
  assert.equal(m.snapshot().state.players[0].characters.find(c=>c?.instanceId===second).state,"RESTED");
});

test("Pedro's On K.O. menu permits zero or one specific active opposing DON!! and retains its separate Character K.O. option",()=>{
  const source=defendWith("ST02-001","OP08-030");
  const next=source.s;
  next.state.players[1].characters[0].state="RESTED";
  giveAvailableDon(source.a);
  source.a.donCostArea[0].state="RESTED";
  const attacker=field(source.a,"EB02-004"),rested=field(source.a,"OP01-023",true);
  const m=hydrate(next);declare(m,attacker,source.source);pass(m);pass(m);
  assert.equal(m.observe().phase,"PLAYER_CHOICE");
  const all=m.observe().legalActions;
  assert.deepEqual(all.map(x=>x.summary),["Rest up to 1 opposing DON!!","K.O. up to 1 opposing rested Character with cost 6 or less"]);
  const ko=hydrate(structuredClone(m.snapshot()));act(ko,all[1].command);target(ko,[rested]);
  assert.equal(ko.snapshot().state.players[0].trash.at(-1).cardId,"OP01-023");
  act(m,all[0].command);
  const available=source.a.donCostArea.filter(d=>d.state==="ACTIVE").map(d=>d.instanceId);
  assert.deepEqual(new Set(m.observe().legalActions.map(x=>x.command.selectedInstanceIds.join())), new Set(["",...available]));
  const zero=hydrate(structuredClone(m.snapshot()));target(zero,[]);
  assert.equal(zero.snapshot().state.players[0].donCostArea.filter(d=>d.state==="ACTIVE").length,available.length);
  const last=available.at(-1);target(m,[last]);
  const now=m.snapshot().state.players[0].donCostArea;
  assert.equal(now.filter(d=>d.state==="ACTIVE").length,available.length-1);
  assert.equal(now.find(d=>d.instanceId===last).state,"RESTED");
});

test("Purinpurin selects any opposing rested Character, then compares its modified cost with its own given DON!!",()=>{
  const s=start(deck("OP04-020",["OP15-031"]),deck("ST01-001",["OP01-012","EB01-005","OP01-023"]),"p2");
  const [a,b]=s.state.players;giveAvailableDon(a);giveAvailableDon(b);
  const purin=hand(a,"OP15-031"), match=field(b,"OP01-012",true), mismatch=field(b,"EB01-005",true);
  const zero=field(b,"EB01-005",true),active=field(b,"OP01-023");
  const setup=hydrate(s);
  for(const id of [match,mismatch])act(setup,{type:"ATTACH_DON",count:1,targetInstanceId:id});
  const before=setup.snapshot();
  before.state.turn.activePlayerIndex=0;
  const m=hydrate(before);
  act(m,{type:"ATTACH_DON",count:1,targetInstanceId:a.leader.instanceId});
  // Issho supplies a continuous -1 cost during its own turn.
  assert.deepEqual(m.observe().opponent.board.map(c=>c.cost),[1,0,0,2]);
  play(m,purin);
  assert.deepEqual(new Set(m.observe().legalActions.map(a=>a.command.selectedInstanceIds.join())),
    new Set(["",match,mismatch,zero]));
  assert.throws(()=>target(m,[active]));
  for(const [id,knockedOut] of [[match,true],[mismatch,false],[zero,true],[null,false]]){
    const branch=hydrate(structuredClone(m.snapshot()));target(branch,id?[id]:[]);
    assert.equal(branch.observe().phase,"MAIN");
    const remains=branch.snapshot().state.players[1].characters.filter(Boolean);
    assert.equal(remains.length,knockedOut?3:4);
    if(id)assert.equal(remains.some(c=>c.instanceId===id),!knockedOut);
  }
});
