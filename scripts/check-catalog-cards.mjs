import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCatalogRulesFixture as createCatalogMatch, hydrateRulesFixture as hydrate, coverage } from "../catalog-game.mjs";
const load = (name) =>
  JSON.parse(readFileSync(new URL("../data/" + name, import.meta.url)));
const cards = load("cards.json"),
  ids = process.argv.includes("--all") ? Object.keys(cards) : load("catalog-expansion.json");
const coverageRows = coverage(ids);
assert.deepEqual(
  coverageRows.filter((r) => r.errors.length),
  [],
);
const tally = {
  identities: ids.length,
  authored: coverageRows.filter((r) => r.kind === "effect").length,
  setup: 0,
  played: 0,
  counter: 0,
  lifeTriggers: 0,
  leaders: 0,
};
const gated = [],
  failures = [];
const other = { leader: "ST01-001", cards: { "OP01-012": 50 } };
function setup(id) {
  const c = cards[id],
    deck =
      c.kind === "LEADER"
        ? { ...other, leader: id }
        : {
            leader: "ST01-001",
            cards: {
              [id]: 4,
              [id === "OP01-012" ? "OP01-018" : "OP01-012"]: 46,
            },
          };
  const m = createCatalogMatch(deck, other, "exercise-" + id);
  for (let i = 0; i < 20 && m.observe().phase !== "MAIN"; i++) m.bot();
  const snap = m.snapshot(),
    state = snap.state,
    p = state.players[0];
  assert.equal(state.turn.phase, "MAIN");
  state.turn.number = 4;
  p.donCostArea.push(...p.donDeck.splice(0));
  // Put the subject in hand without changing the number of cards in any zone.
  if (c.kind !== "LEADER" && !p.hand.some((x) => x.cardId === id)) {
    const zone = [p.deck, p.life].find((z) => z.some((x) => x.cardId === id));
    const target = zone.find((x) => x.cardId === id);
    [target.cardId, p.hand[0].cardId] = [p.hand[0].cardId, target.cardId];
  }
  return snap;
}
function attackIntoP1(snapshot) {
  snapshot.state.turn.activePlayerIndex = 1;
  const [p, q] = snapshot.state.players;
  const m = hydrate(snapshot);
  m.command(m.observe().revision, {
    type: "DECLARE_ATTACK",
    attackerInstanceId: q.leader.instanceId,
    targetInstanceId: p.leader.instanceId,
  });
  if (m.observe().phase === "BLOCK_STEP")
    m.command(m.observe().revision, { type: "PASS" });
  return m;
}
function resolvePrompts(match) {
  let n = 0;
  while (match.observe().prompt && n++ < 35) match.bot();
  assert.ok(!match.observe().prompt, "Unresolved effect choice");
}
for (const id of ids) {
  try {
    const c = cards[id],
      snap = setup(id);
    tally.setup++;
    if (c.kind === "LEADER") {
      tally.leaders++;
      continue;
    }
    if (c.trigger) {
      const trial = structuredClone(snap),
        p = trial.state.players[0];
      if (["OP07-055","OP14-036"].includes(id)) {
        for (const seat of trial.state.players) {
          const i = seat.deck.findIndex(c => c.cardId === "OP01-012");
          seat.characters[0] = {...seat.deck.splice(i,1)[0], zone:"CHARACTER", state:"ACTIVE", turnPlayed:0};
        }
      }
      const hand = p.hand.find((x) => x.cardId === id);
      [hand.cardId, p.life[0].cardId] = [p.life[0].cardId, hand.cardId];
      const battle = attackIntoP1(trial);
      assert.equal(battle.observe().phase, "COUNTER_STEP", id);
      battle.command(battle.observe().revision, { type: "PASS" });
      const triggered = battle.observe();
      assert.equal(triggered.phase, "REVEAL_TRIGGER", id + " Life decision");
      assert.ok(
        triggered.prompt.cards.some((c) => c.cardId === id),
        id + " is the revealed card",
      );
      battle.command(triggered.revision, {
        type: "REVEAL_TRIGGER",
        reveal: true,
        promptId: battle.snapshot().state.pendingPrompt.promptId,
      });
      resolvePrompts(battle);
      tally.lifeTriggers++;
    }
    const main = hydrate(snap),
      o = main.observe();
    const hand = o.self.hand.find((x) => x.cardNumber === id);
    const play = o.legalActions.find(
      (a) =>
        a.command.type === "PLAY_CARD" &&
        a.command.cardInstanceId === hand.instanceId,
    );
    if (play) {
      main.act(o.revision, play.actionId);
      resolvePrompts(main);
      tally.played++;
    } else if (!c.effect.includes("[Counter]")) gated.push(id);
    if (c.kind === "EVENT" && c.effect.includes("[Counter]")) {
      const battle = attackIntoP1(setup(id)),
        counter = battle.observe();
      const action = counter.legalActions.find(
        (a) =>
          a.command.type === "USE_COUNTER_EVENT" &&
          counter.self.hand.some(
            (x) =>
              x.cardNumber === id && x.instanceId === a.command.cardInstanceId,
          ),
      );
      if (action) {
        battle.act(counter.revision, action.actionId);
        resolvePrompts(battle);
        tally.counter++;
      } else gated.push(id);
    }
  } catch (e) {
    failures.push([id, e.message]);
  }
}
console.log(JSON.stringify({ tally, gated, failures }, null, 2));
if (failures.length || gated.length) process.exitCode = 1;
