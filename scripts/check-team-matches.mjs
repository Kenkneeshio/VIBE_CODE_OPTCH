import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStoreMatch } from "../team-match.mjs";
import { catalogDeck, leaderColors } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { decks } from "./sim-engine.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const cards = load("../data/cards.json"),
  prints = load("../data/oppp-print-codes.json");
const allIds = new Set(Object.keys(cards));
const all = load("../public/preloaded-decks.json").map((p) => {
  const d = catalogDeck(readDeck(p.text, cards, prints, allIds));
  assert.deepEqual(d.cards, decks[d.leader].cards);
  return d;
});
const pairs = all.flatMap((a, i) =>
  all
    .slice(i + 1)
    .filter((b) => leaderColors(a.leader) !== leaderColors(b.leader))
    .map((b) => [a, b]),
);
const used = new Set();
const records = Object.fromEntries(
  all.map((d) => [
    d.leader,
    { wins: 0, losses: 0, teamWins: 0, teamLosses: 0 },
  ]),
);
let rounds = 0,
  duels = 0;
for (const [i, team] of pairs.entries()) {
  let j = (i + Math.ceil(pairs.length / 2)) % pairs.length;
  while (pairs[j].some((deck) => team.includes(deck)))
    j = (j + 1) % pairs.length;
  const rival = pairs[j];
  for (const round of [1, 2]) {
    const [a, b] = round === 1 ? [team, rival] : [rival, team];
    const seed = "paired/" + i + "/" + j + "/" + round;
    const m = createStoreMatch(a[0], b[0], a[1], b[1], seed, round);
    let o = m.observe();
    for (let n = 0; o.phase !== "finished" && n < 1800; n++) o = m.bot();
    assert.equal(o.phase, "finished", seed);
    assert.ok(
      o.tables.every((t) => t.finished && t.winner),
      seed,
    );
    assert.equal(o.score.A + o.score.B, 5, seed);
    assert.equal(o.winner, o.score.A > o.score.B ? "Team A" : "Team B", seed);
    o.tables.forEach((t, k) => {
      for (const [side, deck] of [
        ["A", a[k]],
        ["B", b[k]],
      ]) {
        const record = records[deck.leader];
        record[t.winner === side ? "wins" : "losses"]++;
        record[o.winner === "Team " + side ? "teamWins" : "teamLosses"]++;
      }
    });
    rounds++;
    duels += o.tables.length;
  }
  team.forEach((d) => used.add(d.leader));
}
assert.equal(used.size, all.length);
console.log(
  process.argv.includes("--json")
    ? JSON.stringify({ partnerships: pairs.length, rounds, duels, records })
    : `${used.size} preloaded decks, ${pairs.length} legal teammate pairings, ${rounds} completed team rounds, ${duels} scored duels.`,
);
