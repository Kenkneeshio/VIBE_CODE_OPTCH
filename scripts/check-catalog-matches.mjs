import { createCatalogMatch } from "../catalog-game.mjs";
import { decks } from "./sim-engine.mjs";
const all = Object.values(decks);
const records = Object.fromEntries(
  all.map((d) => [d.id, { wins: 0, losses: 0 }]),
);
let bad = 0;
let finished = 0;
for (const [i, a] of all.entries()) {
  for (const b of all.slice(i + 1)) {
    for (const first of ["p1", "p2"]) {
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
    ? JSON.stringify({ games: finished, records })
    : `Completed ${finished} of ${all.length * (all.length - 1)} paired preload matches.`,
);
process.exitCode = bad ? 1 : 0;
