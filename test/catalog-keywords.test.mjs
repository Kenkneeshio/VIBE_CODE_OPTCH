import assert from "node:assert/strict";
import test from "node:test";
import {cardClassification, createCatalogRulesFixture as createCatalogMatch, hydrate} from "../catalog-game.mjs";

const deck = id => ({leader: "ST01-001", cards: {[id]: 50}});

function battleBoard(attacker, defender, {newlyPlayed = false, restedDefender = false} = {}) {
  const setup = createCatalogMatch(deck(attacker), deck(defender), "keyword-rulings");
  while (setup.observe().phase !== "MAIN") setup.bot();
  const snapshot = setup.snapshot();
  snapshot.state.turn.number = 5;
  const [p, q] = snapshot.state.players;
  function field(player, turnPlayed, state) {
    const card = {...player.deck.shift(), zone: "CHARACTER", turnPlayed, state};
    player.characters[0] = card;
    return card.instanceId;
  }
  const from = field(p, newlyPlayed ? 5 : 0, "ACTIVE");
  const guard = field(q, 0, restedDefender ? "RESTED" : "ACTIVE");
  const to = q.leader.instanceId;
  const game = hydrate(snapshot);
  const play = command => game.command(game.observe().revision, command);
  return {game, from, guard, to, play, defend: () => play({type: "DECLARE_ATTACK", attackerInstanceId: from, targetInstanceId: to})};
}

test("catalog classifications expose unconditional combat keywords and Life Trigger only on their source card", () => {
  const cases = {"ST01-006": ["blocker"], "OP01-025": ["rush"], "OP01-121": ["banish", "doubleAttack"],
    "ST32-005": ["rushCharacter"], "ST32-004": [], "ST01-014": ["trigger"], "P-118": []};
  for (const [id, expected] of Object.entries(cases)) {
    assert.deepEqual(cardClassification(id).keywords.toSorted(), expected.toSorted(), id);
  }
});

test("Hyouzou carries Bandai's corrected Merfolk trait into the engine definition", () => {
  assert.deepEqual(cardClassification("OP06-034").traits, ["Merfolk"]);
});

test("Rush and Rush: Character produce different first-turn targets for a newly played Character", () => {
  for (const [id, leader, character] of [["OP01-025", true, true], ["ST32-005", false, true], ["OP01-012", false, false]]) {
    const {game, from, to, guard, play} = battleBoard(id, "OP01-012", {newlyPlayed: true, restedDefender: true});
    const commands = game.observe().legalActions.map(a => a.command)
      .filter(cmd => cmd.type === "DECLARE_ATTACK" && cmd.attackerInstanceId === from);
    for (const [target, allowed] of [[to, leader], [guard, character]]) {
      assert.equal(commands.some(cmd => cmd.targetInstanceId === target), allowed, id);
      if (!allowed) assert.throws(() => play({type: "DECLARE_ATTACK", attackerInstanceId: from, targetInstanceId: target}));
    }
  }
});

test("Blocker must be ready and an Unblockable attack rejects a blocker declaration", () => {
  for (const [id, rested, canBlock] of [["OP01-025", false, true], ["OP01-025", true, false], ["OP18-098", false, false]]) {
    const {game, guard, play, defend} = battleBoard(id, "ST01-006", {restedDefender: rested});
    defend();
    const block = game.observe().legalActions.find(a => a.command.type === "DECLARE_BLOCKER");
    assert.equal(Boolean(block), canBlock, id);
    if (block) {
      play(block.command);
      assert.equal(game.snapshot().state.players[1].characters[0].state, "RESTED");
    } else {
      assert.throws(() => play({type: "DECLARE_BLOCKER", blockerInstanceId: guard}));
    }
  }
});

test("Banish trashes Life without offering its Trigger; Double Attack removes two and a normal hit removes one", () => {
  for (const [id, damage, banish] of [["OP04-014", 1, true], ["OP18-106", 2, false], ["OP01-025", 1, false]]) {
    const {game, play, defend} = battleBoard(id, "ST01-014");
    const before = game.snapshot().state.players[1];
    defend();
    let offers = 0;
    for (let step = 0; step < 8; step++) {
      const view = game.observe();
      if (view.phase === "MAIN") break;
      if (view.phase === "REVEAL_TRIGGER") {
        offers++;
        play({type: "REVEAL_TRIGGER", reveal: false, promptId: view.promptId});
      } else {
        assert.ok(["BLOCK_STEP", "COUNTER_STEP"].includes(view.phase), view.phase);
        play({type: "PASS"});
      }
    }
    const after = game.snapshot().state.players[1];
    assert.equal(game.observe().phase, "MAIN");
    assert.equal(before.life.length - after.life.length, damage, id);
    assert.equal(offers, banish ? 0 : damage, id);
    assert.equal(after.trash.length - before.trash.length, banish ? damage : 0, id);
    assert.equal(after.hand.length - before.hand.length, banish ? 0 : damage, id);
  }
});
