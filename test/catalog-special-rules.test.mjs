import assert from "node:assert/strict";
import test from "node:test";
import {createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

const common = {leader: "ST01-001", cards: {"OP01-012": 50}};
function keepHands(game) {
  for (let i = 0; i < 2; i++) game.command(game.observe().revision, {type: "PLAYER_CHOICE", choiceId: "KEEP"});
  assert.equal(game.observe().phase, "MAIN");
}

// Bandai OP13 Q&A specifies the interval after turn order selection and before opening hands.
// https://en.onepiece-cardgame.com/pdf/qa_op13.pdf
test("Imu may play or decline one eligible starting Stage before either opening hand", () => {
  const imu = {leader: "OP13-079", cards: {"OP05-097": 4, "OP01-012": 46}};
  for (const count of [0, 1]) {
    const game = createCatalogMatch(imu, common, "imu-pregame-choice");
    const start = game.snapshot().state;
    assert.equal(start.pregame.phase, "START_OF_GAME_FX");
    assert.equal(start.pregame.firstPlayerIndex, 0);
    assert.deepEqual(start.players.map(p => p.hand.length), [0, 0]);
    const options = game.observe();
    const ids = new Set(start.players[0].deck.filter(c => c.cardId === "OP05-097").map(c => c.instanceId));
    for (const a of options.legalActions) {
      assert.ok(a.command.keptCardInstanceIds.length <= 1);
      assert.ok(a.command.keptCardInstanceIds.every(id => ids.has(id)));
    }
    const choice = options.legalActions.find(a => a.command.keptCardInstanceIds.length === count);
    assert.ok(choice);
    game.act(options.revision, choice.actionId);
    keepHands(game);
    assert.equal(game.snapshot().state.players[0].stage?.cardId, count ? "OP05-097" : undefined);
    assert.deepEqual(game.snapshot().state.players.map(p => p.hand.length), [5, 5]);
  }
});

test("Enel starts with six DON!! total and follows the normal first-player DON!! placement", () => {
  const game = createCatalogMatch({...common, leader: "OP15-058"}, common, "enel-six-don");
  assert.deepEqual(game.snapshot().state.players.map(p => p.donDeck.length), [6, 10]);
  keepHands(game);
  const p = game.snapshot().state.players[0];
  assert.equal(p.donDeck.length, 5);
  assert.equal(p.donCostArea.length, 1);
});

test("Brook's final draw allows Main Phase and causes defeat at that turn's end", () => {
  const game = createCatalogMatch({...common, leader: "OP15-022"}, common, "brook-delayed-loss");
  keepHands(game);
  const snapshot = game.snapshot();
  const p = snapshot.state.players[0];
  p.trash.push(...p.deck.splice(1).map(c => ({...c, zone: "TRASH"})));
  snapshot.state.turn.activePlayerIndex = 1;
  snapshot.state.turn.number = 3;
  const trial = hydrate(snapshot);
  const advance = () => trial.command(trial.observe().revision, {type: "ADVANCE_PHASE"});
  advance();
  assert.equal(trial.snapshot().state.players[0].deck.length, 0);
  assert.equal(trial.observe().phase, "MAIN");
  assert.equal(trial.observe().winner, null);
  advance();
  assert.equal(trial.observe().phase, "finished");
  assert.equal(trial.observe().winner, "p2");
});

// https://en.onepiece-cardgame.com/pdf/qa_op01.pdf
test("Kid restricts the very first attack to any rested Character named Kid, including on resume", () => {
  const deck = {leader: "ST02-001", cards: {"OP01-051": 42, "OP05-074": 4, "OP01-012": 4}};
  let game = createCatalogMatch(deck, common, "kid-targets");
  keepHands(game);
  const prepared = game.snapshot();
  prepared.state.turn.number = 5;
  const owner = prepared.state.players[0];
  owner.donCostArea.push(...owner.donDeck.splice(0));
  game = hydrate(prepared);
  const view = game.observe();
  const kidInHand = view.self.hand.find(c => c.cardNumber === "OP01-051");
  game.command(view.revision, {type: "PLAY_CARD", cardInstanceId: kidInHand.instanceId});
  const field = game.snapshot();
  const p = field.state.players[0];
  const kid = p.characters[0];
  function fieldOtherCard(id, slot) {
    const index = p.deck.findIndex(c => c.cardId === id);
    assert.ok(index >= 0);
    p.characters[slot] = {...p.deck.splice(index, 1)[0], zone: "CHARACTER", state: "RESTED", turnPlayed: 0};
    return p.characters[slot].instanceId;
  }
  const sameName = fieldOtherCard("OP05-074", 1);
  const other = fieldOtherCard("OP01-012", 2);
  field.state.turn.activePlayerIndex = 1;
  field.state.turn.number = 6;
  for (const [rested, given, legacy] of [[true, true, false], [true, true, true], [false, true, false], [true, false, false]]) {
    const fixture = structuredClone(field);
    const player = fixture.state.players[0];
    player.characters[0].state = rested ? "RESTED" : "ACTIVE";
    if (given) {
      const don = player.donCostArea.pop();
      player.characters[0].attachedDon = [{...don, attachedTo: kid.instanceId}];
    }
    if (legacy) {
      delete fixture.errataVersion;
      fixture.state.prohibitions = fixture.state.prohibitions.filter(p => p.sourceCardInstanceId !== kid.instanceId);
    }
    const trial = hydrate(fixture);
    const o = trial.observe();
    const eligible = o.legalActions.filter(a => a.command.type === "DECLARE_ATTACK").map(a => a.command.targetInstanceId);
    assert.ok(eligible.includes(sameName), "another printing with the same Character name");
    assert.equal(eligible.includes(kid.instanceId), rested);
    for (const target of [p.leader.instanceId, other]) {
      assert.equal(eligible.includes(target), !(rested && given));
      if (rested && given) {
        assert.throws(() => trial.command(o.revision, {type: "DECLARE_ATTACK",
          attackerInstanceId: fixture.state.players[1].leader.instanceId, targetInstanceId: target}));
        assert.equal(trial.observe().revision, o.revision);
      }
    }
  }
});
