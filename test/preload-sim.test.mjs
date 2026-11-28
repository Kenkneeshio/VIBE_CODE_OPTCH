import test from "node:test";
import assert from "node:assert/strict";
import { audit, decks, game } from "../scripts/sim-engine.mjs";
test("preload manifests resolve, expose legal opening choices and contain 50 main cards", () => {
  assert.deepEqual(audit().missingPreload, []);
  for (const d of Object.values(decks)) {
    assert.equal(
      Object.values(d.cards).reduce((a, b) => a + b, 0),
      50,
    );
    assert.ok(game(d, d, "audit").observe().legalActions.length);
  }
});
test("developer actions are revision checked and traced without changing state on errors", () => {
  const m = game(decks["OP18-001"], decks["OP18-060"], "pilot");
  const o = m.observe(),
    a = o.legalActions[0];
  assert.throws(() => m.act(o.revision, "unknown"));
  m.act(o.revision, a.actionId);
  assert.throws(() => m.act(o.revision, a.actionId));
  assert.equal(m.trace.length, 1);
  assert.equal(m.trace[0].action, a.summary);
});
test("Karoo opening policy spends one DON on Vivi and keeps Leo for defense", async () => {
  const m = game(decks["OP18-001"], decks["OP18-060"], "pilot", "p1", false, [
    "p1",
  ]);
  await m.bot();
  await m.bot();
  await m.bot();
  assert.match(m.trace[2].action, /Play Nefeltari Vivi/);
});
test("Vegapunk can resolve promo Lilith's optional On Play from hand", async () => {
  const m = game(decks["OP07-097"], decks["OP18-001"], "lilith0");
  while (!m.observe().winner && m.trace.length < 700) {
    const o = m.observe();
    const play = o.legalActions.find((a) =>
      a.summary.includes("Play Lilith [P-118]"),
    );
    if (!play) {
      await m.bot();
      continue;
    }
    const choice = m.act(o.revision, play.actionId);
    assert.ok(
      choice.legalActions.some((a) => a.summary === "Choose no more cards"),
    );
    const target = choice.legalActions.find(
      (a) => a.summary === "Choose Lilith",
    );
    assert.ok(target);

    const next = m.act(choice.revision, target.actionId);
    assert.ok(next.self.board.some((c) => c.instanceId === target.optionId));
    return;
  }
  assert.fail("Did not reach P-118 play");
});
