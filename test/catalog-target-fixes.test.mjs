import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

const fixtureIds = ["OP13-064", "EB01-041", "ST01-006", "OP15-086", "OP15-111",
  "OP12-099", "ST13-007", "ST13-008", "ST13-010", "ST13-011", "ST13-014", "ST13-015",
  "OP17-112", "ST16-002", "ST11-002", "OP06-108", "OP15-119", "OP03-056"];
const deck = leader => ({leader, cards: {...Object.fromEntries(fixtureIds.map(id => [id, 1])), "ST04-009": 50-fixtureIds.length}});
function choose(game, condition) {
  const obs = game.observe(true);
  const option = obs.legalActions.find(a => condition(a.command, a.summary));
  assert.ok(option, JSON.stringify([obs.phase, obs.legalActions.map(a => [a.command, a.summary])]));
  game.act(obs.revision, option.actionId);
}
function setup(first = "ST01-001", second = "ST02-001") {
  const game = createCatalogMatch(deck(first), deck(second), "catalog-targets", "p1");
  for (let n = 0; n < 2; n++) choose(game, cmd => cmd.choiceId === "KEEP");
  const snapshot = game.snapshot();
  snapshot.state.turn.number = 3;
  for (const player of snapshot.state.players) {
    player.donCostArea.push(...player.donDeck.splice(0));
  }
  return snapshot;
}
function place(player, id, zone) {
  const card = {...player.deck.shift(), cardId: id, zone};
  if (zone === "CHARACTER") player.characters[player.characters.indexOf(null)] = card;
  else if (zone === "LIFE") player.life.unshift(card);
  else player[zone.toLowerCase()].push(card);
  return card;
}
function play(game, card) {
  choose(game, cmd => cmd.type === "PLAY_CARD" && cmd.cardInstanceId === card.instanceId);
}
const target = (...ids) => cmd => cmd.type === "SELECT_TARGET" &&
  cmd.selectedInstanceIds.length === ids.length && ids.every(id => cmd.selectedInstanceIds.includes(id));
const accept = cmd => cmd.choiceId === "accept";

test("Roger protects Roger Pirates and Former Roger Pirates while negating unrelated allies", () => {
  const snap = setup("OP12-001");
  const own = snap.state.players[0];
  const former = place(own, "EB01-041", "CHARACTER");
  const unrelated = place(own, "ST01-006", "CHARACTER");
  const roger = place(own, "OP13-064", "HAND");
  const game = hydrate(snap);
  play(game, roger);
  const obs = game.observe(true).self;
  assert.equal(obs.leader.effectsNegated, false);
  for (const [id, expected] of [[former.instanceId, false], [unrelated.instanceId, true]]) {
    assert.equal(obs.board.find(c => c.instanceId === id).effectsNegated, expected);
  }
});

test("Nami grants Rush only to the Straw Hat actually played from trash", () => {
  const snap = setup();
  const own = snap.state.players[0];
  const nami = place(own, "OP15-086", "HAND");
  const chopper = place(own, "ST01-006", "TRASH");
  place(own, "ST04-009", "TRASH");
  const game = hydrate(snap);
  play(game, nami);
  assert.deepEqual(game.observe().prompt.validTargets, [chopper.instanceId]);
  const skipped = hydrate(structuredClone(game.snapshot()));
  choose(skipped, target());
  assert.equal(skipped.observe().self.board.length, 1);
  choose(game, target(chopper.instanceId));
  const obs = game.observe(true);
  for (const c of obs.self.board) assert.equal(c.effectiveKeywords.includes("RUSH"), c.cardNumber === "ST01-006");
  const runner = obs.self.board.find(c => c.cardNumber === "ST01-006");
  assert.ok(obs.legalActions.some(a => a.command.attackerInstanceId === runner.instanceId));
});

test("Bonney may give zero, one or two rested DON!! to a single recipient", () => {
  const snap = setup("OP13-100");
  const own = snap.state.players[0];
  own.donCostArea[0].state = "RESTED";
  const trigger = place(own, "OP06-108", "HAND");
  const second = place(own, "OP06-108", "HAND");
  const game = hydrate(snap);
  play(game, trigger);
  assert.equal(game.observe().phase, "OPTIONAL_EFFECT");
  const declined = hydrate(structuredClone(game.snapshot()));
  choose(declined, cmd => cmd.type === "PASS");
  play(declined, second);
  assert.equal(declined.observe().phase, "OPTIONAL_EFFECT");
  choose(game, accept);
  choose(game, target(own.leader.instanceId));
  for (let count = 0; count <= 2; count++) {
    const trial = hydrate(structuredClone(game.snapshot()));
    for (let round = 0; round < count; round++) choose(trial, target(own.leader.instanceId));
    if (count < 2) choose(trial, target());
    const after = trial.observe();
    assert.equal(after.self.leader.don, count);
    assert.equal(after.self.board[0].don, 0);
    assert.equal(after.self.restedDon, 2-count);
    play(trial, second);
    assert.equal(trial.observe().phase, "MAIN");
  }
});

test("Noland can grant Rush to either a Kalgara Leader or a Kalgara Character", () => {
  const snap = setup("OP08-098");
  const own = snap.state.players[0];
  const nolandHand = place(own, "OP15-111", "HAND");
  const kalgara = place(own, "OP12-099", "CHARACTER");
  const prep = hydrate(snap);
  play(prep, nolandHand);
  const ready = prep.snapshot();
  const actor = ready.state.players[0];
  const noland = actor.characters.find(c => c?.cardId === "OP15-111");
  noland.turnPlayed = 0;
  const don = actor.donCostArea.pop();
  noland.attachedDon = [{...don, attachedTo: noland.instanceId}];
  const game = hydrate(ready);
  choose(game, cmd => cmd.attackerInstanceId === noland.instanceId);
  assert.deepEqual(new Set(game.observe().prompt.validTargets), new Set([own.leader.instanceId, kalgara.instanceId]));
  for (const id of [own.leader.instanceId, kalgara.instanceId]) {
    const trial = hydrate(structuredClone(game.snapshot()));
    choose(trial, target(id));
    const field = trial.snapshot().state.activeEffects;
    assert.ok(field.some(e => e.appliesTo?.includes(id) && e.modifiers?.some(m => m.params.keyword === "RUSH")));
  }
});

// Bandai OP15 Q&A explicitly permits revealing already face-up Life and
// distinguishes activating an Event from invoking a Main effect from trash.
// https://en.onepiece-cardgame.com/pdf/faq_op15-eb04.pdf?20260313
test("Luffy may reveal Life after an opponent's Event or Blocker and gains 1000 per cost", () => {
  for (const origin of ["Event", "Blocker"]) {
    const snap = setup();
    const [own, rival] = snap.state.players;
    const luffy = place(own, "OP15-119", "HAND");
    const event = place(rival, "OP03-056", "HAND");
    const blocker = place(rival,"ST01-006","CHARACTER");
    const prep = hydrate(snap);
    play(prep, luffy);
    for (const visibility of ["UP", "DOWN", "EMPTY"]) {
      const ready = structuredClone(prep.snapshot());
      const player = ready.state.players[0];
      if (visibility === "EMPTY") player.life = [];
      else { player.life[0].cardId = "OP15-086"; player.life[0].face = visibility; }
      const trial = hydrate(ready);
      if (origin === "Event") {
        choose(trial, cmd => cmd.type === "ADVANCE_PHASE");
        play(trial, event);
      } else {
        choose(trial, cmd => cmd.attackerInstanceId === own.leader.instanceId && cmd.targetInstanceId === rival.leader.instanceId);
        choose(trial, cmd => cmd.blockerInstanceId === blocker.instanceId);
      }
      if (visibility === "EMPTY") {
        assert.notEqual(trial.observe().phase, "OPTIONAL_EFFECT");
        continue;
      }
      assert.equal(trial.observe().phase, "OPTIONAL_EFFECT");
      for (const reveal of [true,false]) {
        const chosen = hydrate(structuredClone(trial.snapshot()));
        choose(chosen, reveal ? accept : cmd => cmd.type === "PASS");
        const o = chosen.observe(true);
        const field = [o.self, o.opponent].find(p => p.leader.cardNumber === "ST01-001");
        assert.equal(field.board[0].power, field.board[0].printedPower + (reveal ? 8000 : 0));
        const state = chosen.snapshot().state;
        assert.equal(state.players[0].life[0].face, visibility);
        assert.equal(state.eventLog.some(e => e.type === "CARDS_REVEALED" && e.payload.source === "LIFE_TOP"), reveal);
      }
    }
  }
});

for (const [child, adult] of [["ST13-007","ST13-008"], ["ST13-010","ST13-011"], ["ST13-014","ST13-015"]]) {
  test(child + " may decline or apply the Leader bonus after playing the matching Life card", () => {
    const snap = setup();
    const own = snap.state.players[0];
    const source = place(own, child, "CHARACTER");
    own.life[0].cardId = adult;
    const game = hydrate(snap);
    choose(game, cmd => cmd.type === "ACTIVATE_EFFECT" && cmd.cardInstanceId === source.instanceId);
    if (game.observe().phase === "OPTIONAL_EFFECT") choose(game, accept);
    choose(game, target(own.life[0].instanceId));
    assert.ok(game.observe().self.board.some(c => c.cardNumber === adult));
    assert.equal(game.observe().phase, "OPTIONAL_EFFECT");
    for (const [reply, power] of [[cmd => cmd.type === "PASS",5000], [accept,7000]]) {
      const run = hydrate(structuredClone(game.snapshot()));
      choose(run, reply);
      assert.equal(run.observe(true).self.leader.power, power);
    }
  });
}

test("Linlin's second Life branch can take or leave the opponent's top Life after drawing", () => {
  const snap = setup();
  const [own, opponent] = snap.state.players;
  const linlin = place(own, "OP17-112", "HAND");
  const game = hydrate(snap);
  play(game, linlin);
  choose(game, (cmd, label) => label.includes("opponent's top Life"));
  for (const [text, taken] of [["Leave", false], ["owner's hand", true]]) {
    const trial = hydrate(structuredClone(game.snapshot()));
    choose(trial, (cmd, label) => label.includes(text));
    const after = trial.snapshot().state.players[1];
    assert.equal(after.life.length, opponent.life.length - Number(taken));
    assert.equal(after.hand.length, opponent.hand.length + Number(taken));
    if (taken) {
      assert.equal(after.hand.at(-1).cardId, opponent.life[0].cardId);
      assert.deepEqual(after.life, opponent.life.slice(1));
    }
  }
});

test("Gordon must assign the battle bonus to exactly one ally after trashing a Music card", () => {
  const snap = setup();
  const [offense, defense] = snap.state.players;
  const gordon = place(defense, "ST16-002", "HAND");
  const music = place(defense, "ST11-002", "HAND");
  snap.state.turn.activePlayerIndex = 1;
  const prep = hydrate(snap);
  play(prep, gordon);
  const ready = prep.snapshot();
  ready.state.turn.activePlayerIndex = 0;
  const game = hydrate(ready);
  choose(game, cmd => cmd.attackerInstanceId === offense.leader.instanceId && cmd.targetInstanceId === defense.leader.instanceId);
  choose(game, accept);
  choose(game, target(music.instanceId));
  const view = game.observe();
  assert.equal(view.prompt.countMin, 1);
  assert.equal(view.prompt.countMax, 1);
  assert.ok(!view.legalActions.some(a => target()(a.command)));
  choose(game, target(defense.leader.instanceId));
  const cards = [game.observe(true).self, game.observe(true).opponent];
  assert.equal(cards.find(p => p.leader.cardNumber === "ST02-001").leader.power, 6000);
});
