import { game, decks } from "./sim-engine.mjs";
import { readFileSync, writeFileSync } from "node:fs";
const rows = [];
const exploratory = JSON.parse(
  readFileSync(new URL("../data/simulation-results.json", import.meta.url)),
);
const trials = Object.entries(exploratory.decks)
  .filter(([, v]) => v.add && v.cut)
  .map(([id, v]) => [id, v.cut, v.add]);
trials.push(["OP18-001", null, null]);
for (const [id, cut, add] of trials) {
  const d = decks[id],
    v = { ...d, cards: { ...d.cards } };
  if (cut) {
    v.cards[cut]--;
    v.cards[add]++;
  }
  for (const o of Object.values(decks).filter((o) => o.id !== id))
    for (const first of ["p1", "p2"]) {
      const seed = "confirmation-" + id + "-" + o.id + "-" + first;
      const results = [];
      for (const candidate of [false, true]) {
        const m = game(
          candidate ? v : d,
          o,
          seed,
          first,
          false,
          candidate && !cut ? ["p1"] : [],
        );
        while (!m.observe().winner && m.trace.length < 1000) await m.bot();
        if (!m.observe().winner) throw Error("No winner for " + seed);
        results.push(m.observe().winner);
      }
      rows.push({
        leader: id,
        trial: cut ? "deck" : "ai",
        cut,
        add,
        opponent: o.id,
        first,
        seed,
        base: results[0],
        candidate: results[1],
      });
    }
}
writeFileSync(
  new URL("../data/simulation-confirmation.json", import.meta.url),
  JSON.stringify(rows, null, 2) + "\n",
);
const summary = {};
for (const id of Object.keys(decks)) {
  const games = rows.filter((r) => r.leader === id && r.trial === "deck");
  if (!games.length) continue;
  const wins = (k) => games.filter((r) => r[k] === "p1").length;
  const { train, holdout } = exploratory.decks[id].splits;
  const promising =
    wins("candidate") > wins("base") &&
    train.wins.variant >= train.wins.base &&
    holdout.wins.variant >= holdout.wins.base;
  summary[id] = {
    games: games.length,
    baselineWins: wins("base"),
    variantWins: wins("candidate"),
    cut: games[0].cut,
    add: games[0].add,
    promising,
  };
}
writeFileSync(
  new URL("../public/tuning.json", import.meta.url),
  JSON.stringify(summary, null, 2) + "\n",
);
