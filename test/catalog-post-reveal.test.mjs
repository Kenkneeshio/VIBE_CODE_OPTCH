import assert from "node:assert/strict";
import test from "node:test";
import {createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

const deck = (leader, id) => ({leader, cards: {[id]: 50}});
const standard = deck("ST01-001", "OP01-012");
function setup(a, b) {
  const m = createCatalogMatch(a, b, "distinct-choices");
  for (let i = 0; i < 2; i++) m.command(m.observe().revision, {type: "PLAYER_CHOICE", choiceId: "KEEP"});
  const snap = m.snapshot();
  snap.state.turn.number = 4;
  const p = snap.state.players[0];
  p.donCostArea.push(...p.donDeck.splice(0));
  return snap;
}
function giveDon(player, card, count) {
  card.attachedDon = player.donCostArea.splice(0, count).map(d => ({...d, attachedTo: card.instanceId}));
}
function command(m, command) { m.command(m.observe().revision, command); }
function accept(m) {
  assert.equal(m.observe().phase, "OPTIONAL_EFFECT");
  command(m, {type: "PLAYER_CHOICE", choiceId: "accept"});
}
function swing(m, attacker = 0) {
  const players = m.snapshot().state.players;
  command(m, {type: "DECLARE_ATTACK", attackerInstanceId: players[attacker].leader.instanceId,
    targetInstanceId: players[1 - attacker].leader.instanceId});
}
function moveToTrash(player, cards) {
  player.trash.push(...cards.map(c => ({...player.hand[0], instanceId: c.instanceId, cardId: c.cardId, zone: "TRASH"})));
}

test("Doflamingo may decline playing the revealed Warlord after committing the attack cost", () => {
  for (const play of [true, false]) {
    const snap = setup(deck("OP01-060", "OP01-078"), standard);
    const p = snap.state.players[0];
    giveDon(p, p.leader, 2);
    const m = hydrate(snap);
    swing(m);
    accept(m);
    const revealed = m.observe();
    assert.equal(revealed.phase, "SELECT_TARGET");
    const top = p.deck[0].instanceId;
    assert.deepEqual(revealed.legalActions.map(a => a.command.selectedInstanceIds), [[top], []]);
    command(m, {type: "SELECT_TARGET", selectedInstanceIds: play ? [top] : [], promptId: revealed.promptId});
    const after = m.snapshot().state.players[0];
    assert.equal(after.donCostArea.filter(d => d.state === "RESTED").length, 1);
    assert.equal(after.characters.filter(Boolean).length, Number(play));
    if (play) assert.equal(after.characters[0].state, "RESTED");
    else assert.equal(after.deck[0].instanceId, top);
  }
});

test("Arlong reveals the opponent's selected hand card before offering zero or one Life removal", () => {
  for (const [revealedCard, remove] of [["ST01-014", true], ["ST01-014", false], ["OP01-012", false]]) {
    const snap = setup(deck("ST01-001", "OP01-063"), deck("ST01-001", revealedCard));
    const p = snap.state.players[0];
    const card = {...p.deck.shift(), zone: "CHARACTER", state: "ACTIVE", turnPlayed: 0, owner: 0, controller: 0};
    p.characters[0] = card;
    giveDon(p, card, 1);
    const m = hydrate(snap);
    const v = m.observe();
    m.act(v.revision, v.legalActions.find(a => a.command.type === "ACTIVATE_EFFECT" && a.command.cardInstanceId === card.instanceId).actionId);
    accept(m);
    const blind = m.observe();
    assert.equal(blind.phase, "SELECT_TARGET");
    m.act(blind.revision, blind.legalActions[0].actionId);
    if (revealedCard === "ST01-014") {
      assert.equal(m.observe().phase, "OPTIONAL_EFFECT");
      if (remove) accept(m);
      else command(m, {type: "PASS"});
    }
    assert.equal(m.observe().phase, "MAIN");
    const after = m.snapshot().state.players[1];
    assert.equal(after.life.length, snap.state.players[1].life.length - Number(remove));
    if (remove) assert.equal(after.deck.at(-1).cardId, revealedCard);
  }
});

test("Queen must draw without a qualifying Character and can replace the draw after one arrives", () => {
  for (const qualify of [false, true]) {
    const snap = setup(deck("OP04-040", "OP01-051"), standard);
    const p = snap.state.players[0];
    moveToTrash(p, [...p.hand.splice(1), ...p.life.splice(1)]);
    if (qualify) p.characters[0] = {...p.deck.shift(), zone: "CHARACTER", state: "ACTIVE", turnPlayed: 0, owner: 0, controller: 0};
    giveDon(p, p.leader, 1);
    const m = hydrate(snap);
    swing(m);
    if (qualify) {
      const choices = m.observe();
      assert.equal(choices.phase, "PLAYER_CHOICE");
      assert.deepEqual(choices.legalActions.map(a => a.command.choiceId), ["0", "1"]);
      command(m, {type: "PLAYER_CHOICE", choiceId: "1"});
      const amount = m.observe();
      assert.equal(amount.phase, "PLAYER_CHOICE");
      assert.deepEqual(amount.legalActions.map(a => a.command.choiceId), ["choose-value:0", "choose-value:1"]);
      command(m, {type: "PLAYER_CHOICE", choiceId: "choose-value:1"});
    }
    assert.equal(m.observe().phase, "BLOCK_STEP");
    const after = m.snapshot().state.players[0];
    assert.equal(after.hand.length, qualify ? 1 : 2);
    assert.equal(after.life.length, qualify ? 2 : 1);
  }
});

test("Amazon's opponent with zero Life cannot evade the power reduction through the Life payment option", () => {
  for (const life of [0, 1]) {
    const m = hydrate(setup(deck("ST01-001", "OP05-099"), standard));
    const view = m.observe();
    m.act(view.revision, view.legalActions.find(a => a.command.type === "PLAY_CARD").actionId);
    const snap = m.snapshot();
    snap.state.turn.activePlayerIndex = 1;
    const p = snap.state.players[1];
    moveToTrash(p, p.life.splice(life));
    const trial = hydrate(snap);
    swing(trial, 1);
    accept(trial);
    if (life) {
      assert.equal(trial.observe().phase, "PLAYER_CHOICE");
      command(trial, {type: "PLAYER_CHOICE", choiceId: "0"});
      assert.equal(trial.snapshot().state.players[1].life.length, 0);
    } else {
      const target = trial.observe();
      assert.equal(target.phase, "SELECT_TARGET");
      assert.equal(target.activePlayer, "p1");
      const selected = target.legalActions.find(a => a.command.selectedInstanceIds.includes(p.leader.instanceId));
      trial.act(target.revision, selected.actionId);
      assert.equal(trial.observe().opponent.leader.power, 3000);
    }
  }
});
