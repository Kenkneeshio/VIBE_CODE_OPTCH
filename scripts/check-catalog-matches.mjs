import { readFileSync } from "node:fs";
import { catalogDeck, createCatalogMatch } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { decks } from "./sim-engine.mjs";
const all = Object.values(decks);
if (process.argv.includes("--archive")) {
  const load = path => JSON.parse(readFileSync(new URL("../" + path,import.meta.url)));
  const cards = load("data/cards.json"), prints = load("data/oppp-print-codes.json");
  const identities = new Set(Object.keys(cards));
  for (const [index, list] of load("public/archive-decks.json").entries()) {
    const parsed = catalogDeck(readDeck(list.text,cards,prints,identities));
    all.push({...parsed, id:"archive-" + (index + 1) + "/" + parsed.leader});
  }
}
const records = Object.fromEntries(
  all.map((d) => [d.id, { wins: 0, losses: 0 }]),
);
const shardArg = process.argv.find(arg => arg.startsWith("--shard=")) ?? "--shard=1/1";
const shard = /^--shard=(\d+)\/(\d+)$/.exec(shardArg);
if (!shard || Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2]))
  throw Error("Expected --shard=INDEX/COUNT with a one-based index");
let ordinal = 0;
let scheduled = 0;
let bad = 0;
let finished = 0;
for (const [i, a] of all.entries()) {
  for (const b of all.slice(i + 1)) {
    for (const first of ["p1", "p2"]) {
      if (ordinal++ % Number(shard[2]) !== Number(shard[1]) - 1) continue;
      scheduled++;
      const m = createCatalogMatch(a, b, a.id + "/" + b.id, first);
      try {
        let n = 0;
        let o = m.observe();
        while (o.phase !== "finished" && n++ < 800) o = m.bot();
        if (!o.winner) throw Error("Unfinished " + o.phase);
        records[o.winner === "p1" ? a.id : b.id].wins++;
        records[o.winner === "p1" ? b.id : a.id].losses++;
        finished++;
      } catch (e) {
        bad++;
        console.error(
          a.id,
          b.id,
          first,
          m.trace.length,
          e.message,
          JSON.stringify(m.observe().prompt)?.slice(0, 170),
        );
      }
    }
  }
}
console.log(
  process.argv.includes("--json")
    ? JSON.stringify({ games: finished, scheduled, records })
    : `Completed ${finished} of ${scheduled} paired preload matches.`,
);
process.exitCode = bad ? 1 : 0;
