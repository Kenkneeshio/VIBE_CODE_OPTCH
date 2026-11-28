import { readFileSync, writeFileSync } from "node:fs";
import { game, decks, audit } from "./sim-engine.mjs";
const ids = Object.keys(decks),
  catalog = JSON.parse(
    readFileSync(new URL("../data/cards.json", import.meta.url)),
  );
const report = {
  audit: audit(),
  method:
    "Paired deckbuilding and AI-policy trials. Each candidate faces identical seeds and opponents, going first and second. Holdout opponents differ from training opponents.",
  games: 0,
  errors: [],
  decks: {},
};
function variant(d) {
  const entries = Object.keys(d.cards).filter(
    (c) => catalog[c].kind === "CHARACTER",
  );
  const add = entries
    .filter((c) => d.cards[c] < 4)
    .sort(
      (a, b) =>
        catalog[b].counter - catalog[a].counter ||
        catalog[a].cost - catalog[b].cost,
    )[0];
  const cut = entries
    .filter((c) => c !== add && d.cards[c] > 1)
    .sort((a, b) => catalog[b].cost - catalog[a].cost)[0];
  if (!add || !cut) return { list: d };
  return {
    list: {
      ...d,
      cards: { ...d.cards, [cut]: d.cards[cut] - 1, [add]: d.cards[add] + 1 },
    },
    add,
    cut,
  };
}
async function trial(a, b, seed, first, search) {
  report.games++;
  try {
    const m = game(a, b, seed, first, search);
    while (!m.observe().winner && m.trace.length < 1000) await m.bot();
    if (!m.observe().winner) throw Error("Action limit");
    return Number(m.observe().winner === "p1");
  } catch (e) {
    report.errors.push({ a: a.id, b: b.id, seed, first, error: e.message });
    return null;
  }
}
for (const [i, id] of ids.entries()) {
  const d = decks[id],
    v = variant(d);
  const row = { add: v.add, cut: v.cut, splits: {} };
  for (const [split, offsets] of Object.entries({
    train: [1, 5, 9],
    holdout: [3, 7, 11],
  })) {
    const wins = { base: 0, variant: 0, lookahead: 0 },
      totals = { base: 0, variant: 0, lookahead: 0 };
    for (const offset of offsets)
      for (const first of ["p1", "p2"]) {
        const opponent = decks[ids[(i + offset) % ids.length]],
          seed = split + "-" + i + "-" + offset;
        for (const policy of Object.keys(wins)) {
          const result = await trial(
            policy === "variant" ? v.list : d,
            opponent,
            seed,
            first,
            policy === "lookahead",
          );
          if (result !== null) {
            wins[policy] += result;
            totals[policy]++;
          }
        }
      }
    row.splits[split] = { wins, totals };
  }
  report.decks[id] = row;
  console.log(id, JSON.stringify(row.splits.holdout.wins));
}
writeFileSync(
  new URL("../data/simulation-results.json", import.meta.url),
  JSON.stringify(report, null, 2) + "\n",
);
