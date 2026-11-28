import { readFileSync } from "node:fs";
import { createCatalogMatch } from "../catalog-game.mjs";
import { decks } from "./sim-engine.mjs";
const json = (f) =>
  JSON.parse(readFileSync(new URL("../data/" + f, import.meta.url)));
const db = json("cards.json"),
  ids = json("catalog-expansion.json");
const leaders = ids.filter((id) => db[id].kind === "LEADER"),
  mains = ids.filter((id) => db[id].kind !== "LEADER");
let failed = 0;
for (const [i, id] of leaders.entries()) {
  const colors = db[id].color.split("/"),
    group = id.split("-")[0];
  const allowed = mains.filter(
    (c) =>
      db[c].color.split("/").some((x) => colors.includes(x)) &&
      (id !== "P-117" || db[c].traits.split("/").includes("East Blue")),
  );
  allowed.sort(
    (a, b) =>
      Number(!a.startsWith(group + "-")) - Number(!b.startsWith(group + "-")) ||
      a.localeCompare(b),
  );
  const cards = {};
  for (let n = 0; n < 50; n++) {
    const c = allowed[n % Math.min(17, allowed.length)];
    cards[c] = (cards[c] || 0) + 1;
  }
  const other = Object.values(decks)[i % 19],
    m = createCatalogMatch(
      { id, leader: id, cards },
      other,
      "leader-exercise-" + id,
    );
  try {
    let o = m.observe();
    for (let n = 0; n < 1000 && o.phase !== "finished"; n++) o = m.bot();
    if (!o.winner) throw Error("Unfinished");
    console.log(id, o.winner, m.trace.length);
  } catch (e) {
    console.error(
      id,
      m.trace.length,
      e.message,
      JSON.stringify(m.observe().prompt)?.slice(0, 400),
    );
    failed++;
  }
}
process.exitCode = failed ? 1 : 0;
