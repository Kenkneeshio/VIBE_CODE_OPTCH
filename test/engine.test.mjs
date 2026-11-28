import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGame, move, view, stepBots } from "../engine.mjs";
const json = (file) =>
  JSON.parse(readFileSync(new URL("../data/" + file, import.meta.url)));
const cards = json("cards.json"),
  decks = json("decks.json");
const game = (n = 2, id = "ST01-001") => createGame(n, id, cards, decks);
function start(n, id) {
  const g = game(n, id);
  move(g, { type: "keep" }, cards);
  return g;
}
function invariants(g) {
  for (const p of g.players) {
    assert.equal(
      p.hand.length +
        p.deck.length +
        p.life.length +
        p.trash.length +
        p.field.length,
      50,
    );
    assert.ok(p.ready >= 0 && p.total <= 10);
    assert.ok(
      p.ready + p.leader.don + p.field.reduce((sum, c) => sum + c.don, 0) <=
        p.total,
    );
    assert.ok(p.field.length <= 5);
  }
}
test("decks use supported printed effects and 50 matching-color cards", () => {
  for (const d of Object.values(decks)) {
    assert.equal(
      Object.values(d.cards).reduce((a, b) => a + b),
      50,
    );
    for (const [id, n] of Object.entries(d.cards)) {
      assert.ok(n > 0 && n <= 4);
      assert.equal(cards[id].color, cards[d.leader].color);
      assert.equal(cards[id].kind, "CHARACTER");
      assert.equal(cards[id].trigger, "");
      assert.match(
        cards[id].effect,
        /^(?:\[(?:Rush|Blocker)\](?:\s*\([^()]+\))?)?$/,
      );
    }
  }
});
test("opening, mulligan, hidden information, and first-turn restrictions", () => {
  const g = game(2);
  assert.equal(g.players[0].life.length, 0);
  assert.equal(view(g, cards).players[1].hand, 5);
  move(g, { type: "redraw" }, cards);
  const p = g.players[0];
  assert.equal(p.deck.length, 40);
  assert.equal(p.ready, 1);
  assert.equal(p.hand.length, 5);
  assert.throws(() => move(g, { type: "redraw" }, cards));
  assert.throws(() =>
    move(
      g,
      {
        type: "attack",
        from: p.leader.uid,
        seat: 1,
        to: g.players[1].leader.uid,
      },
      cards,
    ),
  );
  invariants(g);
});
test("Luffy reuses one rested DON!! and Zoro applies a single turn-scoped bonus", () => {
  const g = start(2, "ST01-001"),
    p = g.players[0];
  p.ready = 0;
  move(g, { type: "leader", uid: p.leader.uid }, cards);
  assert.equal(view(g, cards).players[0].leader.power, 6000);
  assert.throws(() => move(g, { type: "leader", uid: p.leader.uid }, cards));
  const z = start(2, "OP01-001"),
    q = z.players[0];
  q.field.push({
    card: "ST01-003",
    uid: 10,
    fresh: true,
    rested: false,
    don: 0,
  });
  q.ready = q.total = 3;
  for (let i = 0; i < 2; i++)
    move(z, { type: "attach", uid: q.leader.uid }, cards);
  assert.equal(
    view(z, cards).players[0].field[0].power,
    cards["ST01-003"].power + 1000,
  );
  z.turn = 1;
  assert.equal(
    view(z, cards).players[0].field[0].power,
    cards["ST01-003"].power,
  );
});
test("defender may block, counter and survive a tied base attack", () => {
  const g = start(),
    p = g.players[0],
    e = g.players[1];
  p.field.push({
    card: "ST01-006",
    uid: 20,
    fresh: false,
    rested: false,
    don: 0,
  });
  const counter = Object.keys(cards).find((id) => cards[id].counter === 2000);
  p.hand.push(counter, counter, counter);
  g.turn = 1;
  e.turns = 2;
  g.battle = { from: e.leader.uid, defender: 0, to: p.leader.uid, counter: 0 };
  g.phase = "block";
  move(g, { type: "block", uid: 20 }, cards);
  assert.equal(g.battle.to, 20);
  assert.equal(p.field[0].rested, true);
  for (let i = 0; i < 3; i++)
    move(g, { type: "counter", index: p.hand.lastIndexOf(counter) }, cards);
  e.leader.rested = true;
  move(g, { type: "resolve" }, cards);
  assert.equal(p.field[0].uid, 20);
  assert.equal(p.life.length, 5);
});
test("last life and subsequent lethal hit are distinct", () => {
  const g = start(),
    p = g.players[0],
    e = g.players[1];
  p.life = p.life.slice(0, 1);
  function incoming() {
    g.turn = 1;
    g.phase = "counter";
    e.leader.rested = true;
    g.battle = {
      from: e.leader.uid,
      defender: 0,
      to: p.leader.uid,
      counter: 0,
    };
    move(g, { type: "resolve" }, cards);
  }
  incoming();
  assert.equal(p.life.length, 0);
  assert.equal(p.out, false);
  incoming();
  assert.equal(g.winner, 1);
});
test("starter practice rejects retired multiplayer formats", () => {
  for (const n of [0, 1, 3, 4, 5]) assert.throws(() => game(n), /1v1/);
});
test("a duel plays through to a single winner", () => {
    const g = start(2);
    let steps = 0;
    while (g.phase !== "finished" && steps++ < 2000) {
      invariants(g);
      const p = g.players[0],
        enemy = g.players.findIndex((d, i) => i > 0 && !d.out);
      let a = { type: "end" };
      if (g.phase === "block") a = { type: "pass" };
      else if (g.phase === "counter") a = { type: "resolve" };
      else {
        const affordable = p.hand.findIndex((id) => cards[id].cost <= p.ready);
        const attacker = view(g, cards).players[0];
        const u = [attacker.leader, ...attacker.field].find((o) => o.canAttack);
        if (p.field.length < 5 && affordable >= 0)
          a = { type: "play", index: affordable };
        else if (u && p.ready) a = { type: "attach", uid: u.uid };
        else if (u)
          a = {
            type: "attack",
            from: u.uid,
            seat: enemy,
            to: g.players[enemy].leader.uid,
          };
      }
      move(g, a, cards);
    }
    assert.equal(g.phase, "finished");
    assert.equal(g.players.filter((p) => !p.out).length, 1);
    invariants(g);
  });

test("all-bot exhibitions reach a winner with every supported seat count and starting Leader", () => {
  for(const leader of Object.keys(decks)) for(let run=0;run<12;run++) {
    const g=game(2,leader);
    let decisions=0;
    while(g.phase!=="finished" && decisions++<4000){stepBots(g,cards);invariants(g);}
    assert.equal(g.phase,"finished");
    assert.ok(Number.isInteger(g.winner));
  }
});
