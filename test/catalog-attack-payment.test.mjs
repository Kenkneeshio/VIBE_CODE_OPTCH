import assert from "node:assert/strict";
import test from "node:test";
import {createCatalogRulesFixture, hydrateRulesFixture} from "../catalog-game.mjs";

const deck = leader => ({leader,cards:{"OP08-043":4,"ST01-012":4,"OP11-058":4,"OP14-045":4,"OP02-030":4,"ST04-009":30}});
function choose(game, filter) {
  const obs = game.observe(true), action = obs.legalActions.find(a => filter(a.command));
  assert.ok(action, JSON.stringify([obs.phase,obs.legalActions.map(a=>a.summary)]));
  game.act(obs.revision, action.actionId);
}
function put(player, number, zone) {
  const card = {...player.deck.pop(), cardId:number, zone};
  if (zone === "HAND") player.hand.push(card);
  else player.characters[player.characters.indexOf(null)] = card;
  return card;
}
const end = game => choose(game, c => c.type === "ADVANCE_PHASE");
const play = (game,id) => choose(game, c => c.type === "PLAY_CARD" && c.cardInstanceId === id);
function field(targets = ["ST04-009"], life = 2, ownLeader = "OP02-001", observer = false) {
  const game = createCatalogRulesFixture(deck(ownLeader), deck("ST01-001"), "Newgate", "p1");
  for (let i=0;i<2;i++) choose(game,c=>c.choiceId === "KEEP");
  const snap = game.snapshot(), [own,enemy] = snap.state.players;
  snap.state.turn.number = 3;
  for (const p of [own,enemy]) p.donCostArea.push(...p.donDeck.splice(0));
  own.life = own.life.slice(0,life);
  let prepared = snap;
  if (observer) {
    const watcher = put(enemy, "OP14-045", "HAND");
    snap.state.turn.activePlayerIndex = 1;
    const game = hydrateRulesFixture(snap);
    play(game, watcher.instanceId);
    prepared = game.snapshot();
    prepared.state.turn.activePlayerIndex = 0;
  }
  const attackers = [];
  for (const id of targets) {
    const card = put(prepared.state.players[1],id,"HAND");
    prepared.state.turn.activePlayerIndex = 1;
    const before = hydrateRulesFixture(prepared);
    play(before,card.instanceId);
    prepared = before.snapshot();
    attackers.push(prepared.state.players[1].characters.filter(Boolean).at(-1));
  }
  prepared.state.turn.activePlayerIndex = 0;
  const [source, opposition] = prepared.state.players;
  const newgate = put(source,"OP08-043","HAND");
  const later = put(opposition,"ST01-012","HAND");
  const table = hydrateRulesFixture(prepared);
  play(table,newgate.instanceId);
  end(table);
  return {table,attackers,later};
}
function attack(table,attacker) {
  const target = table.snapshot().state.players[0].leader.instanceId;
  choose(table,c=>c.type === "DECLARE_ATTACK" && c.attackerInstanceId === attacker && c.targetInstanceId === target);
}
function reply(table, ids) {
  const obs = table.observe();
  table.command(obs.revision,{type:"SELECT_TARGET",promptId:obs.promptId,selectedInstanceIds:ids});
}
function assertUnchanged(table, command) {
  const before = structuredClone(table.snapshot());
  assert.throws(() => table.command(before.revision,command));
  assert.deepEqual(table.snapshot(),before);
}

// https://en.onepiece-cardgame.com/pdf/qa_op08.pdf
test("Newgate freezes only the opposing Characters present when its Life and Leader gates hold", () => {
  for (const [targets,life,leader,count] of [[[],2,"OP02-001",0], [["ST04-009"],3,"OP02-001",0],
      [["ST04-009"],2,"ST01-001",0], [["ST04-009"],2,"OP02-001",1]]) {
    const {table,attackers,later} = field(targets,life,leader);
    const taxes = table.snapshot().state.prohibitions.filter(p=>p.conditionalOverride?.action?.type === "TRASH_CARD");
    assert.equal(taxes.length,count);
    if (count) assert.deepEqual(taxes[0].appliesTo,[attackers[0].instanceId]);
    const leaderTrial = hydrateRulesFixture(structuredClone(table.snapshot()));
    attack(leaderTrial,leaderTrial.snapshot().state.players[1].leader.instanceId);
    assert.notEqual(leaderTrial.observe().phase,"SELECT_TARGET");
    play(table,later.instanceId);
    const rush = table.observe().self.board.find(c=>c.cardNumber === "ST01-012");
    attack(table,rush.instanceId);
    assert.notEqual(table.observe().phase,"SELECT_TARGET");
  }
});

test("proposing an attack is reversible, survives resume, and commits an exact payment with its attack", () => {
  const {table,attackers:[unit]} = field(undefined,2,"OP02-001",true);
  const state = table.snapshot().state, player = state.players[1];
  const ids = player.hand.slice(-2).map(c=>c.instanceId);
  const invalidTarget = state.players[0].characters.find(c=>c?.cardId === "OP08-043");
  const illegal = {type:"DECLARE_ATTACK",attackerInstanceId:unit.instanceId,targetInstanceId:invalidTarget.instanceId};
  assertUnchanged(table,illegal);
  assertUnchanged(table,{...illegal,attackPaymentIds:ids});
  attack(table,unit.instanceId);
  const view = table.observe();
  assert.equal(view.prompt.countMin,2);
  assert.equal(view.prompt.countMax,2);
  assert.deepEqual(table.snapshot().state.players[1].hand,player.hand);
  assert.equal(table.snapshot().state.turn.battle,null);
  const resume = () => hydrateRulesFixture(structuredClone(table.snapshot()));
  const back = resume();
  choose(back,c=>c.type === "PASS");
  assert.deepEqual(back.snapshot().state.players,state.players);
  assert.equal(back.observe().phase,"MAIN");
  assert.equal(back.snapshot().trace.at(-1).action,"CANCEL_ATTACK");
  const trial = resume();
  for (const bad of [[],[ids[0]],[ids[0],ids[0]],[ids[0],state.players[0].hand[0].instanceId]]) {
    assertUnchanged(trial,{type:"SELECT_TARGET",promptId:trial.observe().promptId,selectedInstanceIds:bad});
  }
  assertUnchanged(trial,{type:"PASS",promptId:"old-payment"});
  assertUnchanged(trial,{type:"ADVANCE_PHASE"});
  reply(trial,ids);
  const committed = trial.snapshot().state;
  assert.equal(trial.snapshot().trace.at(-1).action,"DECLARE_ATTACK");
  assert.equal(committed.turn.battle.attackerInstanceId,unit.instanceId);
  assert.equal(committed.players[1].hand.length,player.hand.length-2);
  assert.equal(committed.players[1].trash.length,player.trash.length+2);
  const trash = committed.eventLog.filter(e=>e.type === "CARD_TRASHED").at(-1);
  assert.ok(trash && trash.payload.count === 2);
  const observed = trial.observe(true);
  const side = [observed.self,observed.opponent].find(s=>s.seat==="p2");
  assert.ok(side.board.find(c=>c.cardNumber === "OP14-045").effectiveKeywords.includes("RUSH"));
  assert.equal(committed.prohibitions.filter(p=>p.appliesTo.includes(unit.instanceId)).length,1);
});

// https://en.onepiece-cardgame.com/pdf/qa_op11.pdf
test("pre-payment legality prevents buying an illegal OP11-058 attack and rejects unintended discards", () => {
  const {table,attackers:[unit]} = field(["OP11-058"]);
  const view = table.observe(), snap=table.snapshot(), player=snap.state.players[1];
  const targetId=snap.state.players[0].leader.instanceId;
  assert.ok(player.hand.length>=6);
  assert.equal(view.legalActions.some(a=>a.command.attackerInstanceId === unit.instanceId),false);
  const declaration={type:"DECLARE_ATTACK",attackerInstanceId:unit.instanceId,targetInstanceId:targetId};
  const paid={...declaration,attackPaymentIds:player.hand.slice(0,2).map(c=>c.instanceId)};
  assertUnchanged(table,declaration);
  assertUnchanged(table,paid);
  assertUnchanged(table,{...paid,attackerInstanceId:player.leader.instanceId});
  const short=structuredClone(snap);
  short.state.players[1].hand=short.state.players[1].hand.slice(0,1);
  const depleted=hydrateRulesFixture(short);
  assert.equal(depleted.observe().legalActions.some(a=>a.command.attackerInstanceId===unit.instanceId),false);
  assertUnchanged(depleted,declaration);
  const lowered=structuredClone(snap);
  lowered.state.players[1].hand=lowered.state.players[1].hand.slice(0,4);
  const allowed=hydrateRulesFixture(lowered);
  attack(allowed,unit.instanceId);
  assert.equal(allowed.observe().prompt.countMin,2);
});

test("a restand needs a fresh payment on its second declaration and the restriction ends on time", () => {
  const {table:base,attackers:[unit]} = field(["OP02-030"]);
  const snap = base.snapshot();
  const defender = snap.state.players[0].characters.find(c=>c?.cardId==="OP08-043");
  defender.state = "RESTED";
  const table = hydrateRulesFixture(snap);
  for (let attempt=0;attempt<2;attempt++) {
    choose(table,c=>c.attackerInstanceId===unit.instanceId && c.targetInstanceId===defender.instanceId);
    assert.equal(table.observe().prompt.countMin,2);
    reply(table,table.snapshot().state.players[1].hand.slice(0,2).map(c=>c.instanceId));
    for (let n=0;table.observe().phase!=="MAIN" && n<8;n++) {
      choose(table,c=>c.type==="PASS" || c.type==="REVEAL_TRIGGER" && !c.reveal);
    }
    if (!attempt) {
      choose(table,c=>c.type==="ACTIVATE_EFFECT" && c.cardInstanceId===unit.instanceId);
      if (table.observe().phase==="OPTIONAL_EFFECT") choose(table,c=>c.choiceId==="accept");
    }
  }
  end(table);
  assert.equal(table.snapshot().state.prohibitions.some(p=>p.appliesTo.includes(unit.instanceId)),false);
});
