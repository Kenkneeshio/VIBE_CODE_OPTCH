import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import {
  createCatalogMatch,
  catalogDeck,
  leaderColors,
} from "../catalog-game.mjs";
import { createStoreMatch } from "../team-match.mjs";
import { readDeck } from "../deck-box.mjs";
const file = (p) => new URL("../" + p, import.meta.url);
const json = (p) => JSON.parse(readFileSync(file(p)));
const cards = json("data/cards.json"),
  prints = json("data/oppp-print-codes.json"),
  ids = new Set(Object.keys(cards));
const entries = [
  ...json("public/preloaded-decks.json"),
  ...json("public/archive-decks.json"),
];
const decks = entries.map((p) =>
  catalogDeck(readDeck(p.text, cards, prints, ids)),
);
const keys = entries.map(
  (p) => (p.folder === "English Standard archive" ? "archive/" : "") + p.leader,
);
if (new Set(keys).size !== entries.length) throw Error("Duplicate build key");
const jobs = [],
  pairs = [];
for (let i = 0; i < decks.length; i++)
  for (let j = i + 1; j < decks.length; j++) {
    for (const first of ["p1", "p2"])
      jobs.push({
        type: "duel",
        players: [i, j],
        first,
        seed: "round-robin/" + i + "/" + j,
      });
    if (leaderColors(decks[i].leader) !== leaderColors(decks[j].leader))
      pairs.push([i, j]);
  }
for (const [i, team] of pairs.entries()) {
  let j = (i + Math.floor(pairs.length / 2)) % pairs.length;
  while (pairs[j].some((p) => team.includes(p))) j = (j + 1) % pairs.length;
  for (const round of [1, 2]) {
    const [a, b] = round === 1 ? [team, pairs[j]] : [pairs[j], team];
    jobs.push({
      type: "team",
      players: [a[0], b[0], a[1], b[1]],
      round,
      seed: "team-robin/" + i + "/" + round,
    });
  }
}
const cache = file(".cache/format-matches/" + (process.argv[5] || process.pid) + "/");
mkdirSync(cache, { recursive: true });
if (process.argv[2] === "worker") {
  const index = Number(process.argv[3]),
    stride = Number(process.argv[4]);
  const path = new URL(index + ".jsonl", cache);
  writeFileSync(path, "");
  for (let i = index; i < jobs.length; i += stride) {
    const job = jobs[i],
      d = job.players.map((k) => decks[k]);
    try {
      const m =
        job.type === "duel"
          ? createCatalogMatch(...d, job.seed, job.first)
          : createStoreMatch(...d, job.seed, job.round);
      let o = m.observe();
      for (let k = 0; !o.winner && k < (job.type === "duel" ? 1000 : 2000); k++)
        o = m.bot();
      if (!o.winner)
        throw Error("Stalled " + JSON.stringify(m.trace.slice(-5)));
      if (
        o.tables &&
        (o.score.A + o.score.B !== 5 ||
          o.winner !== (o.score.A > o.score.B ? "Team A" : "Team B"))
      )
        throw Error("Invalid score");
      writeFileSync(
        path,
        JSON.stringify({ i, w: o.winner, t: o.tables?.map((t) => t.winner) }) +
          "\n",
        { flag: "a" },
      );
    } catch (e) {
      writeFileSync(path, JSON.stringify({ i, error: e.message, job }) + "\n", {
        flag: "a",
      });
    }
  }
} else {
  const count = Math.min(10, availableParallelism());
  await Promise.all(
    Array.from({ length: count }, (_, i) =>
      promisify(execFile)(process.execPath, [
        fileURLToPath(import.meta.url),
        "worker",
        i,
        count,
        process.pid,
      ]),
    ),
  );
  const records = (team) =>
    Object.fromEntries(
      keys.map((k) => [
        k,
        team
          ? { wins: 0, losses: 0, teamWins: 0, teamLosses: 0 }
          : { wins: 0, losses: 0 },
      ]),
    );
  const duels = { games: 0, records: records(false) },
    teams = {
      partnerships: pairs.length,
      rounds: 0,
      duels: 0,
      records: records(true),
    };
  for (let i = 0; i < count; i++)
    for (const line of readFileSync(new URL(i + ".jsonl", cache), "utf8")
      .trim()
      .split("\n")) {
      const r = JSON.parse(line);
      if (r.error) throw Error(line);
      const job = jobs[r.i];
      if (job.type === "duel") duels.games++;
      else {
        teams.rounds++;
        teams.duels += 2;
      }
      job.players.forEach((p, n) => {
        const team = n % 2 ? "B" : "A";
        if (job.type === "duel")
          duels.records[keys[p]][
            r.w === (n ? "p2" : "p1") ? "wins" : "losses"
          ]++;
        else {
          const row = teams.records[keys[p]];
          row[r.t[Math.floor(n / 2)] === team ? "wins" : "losses"]++;
          row[r.w === "Team " + team ? "teamWins" : "teamLosses"]++;
        }
      });
    }
  writeFileSync(
    file("public/format-results.json"),
    JSON.stringify(
      {
        duels,
        teams,
        builds: entries.map((p, i) => ({
          key: keys[i],
          name: p.name,
          folder: p.folder,
          leader: p.leader,
        })),
      },
      null,
      2,
    ) + "\n",
  );
  console.log(duels.games, teams.partnerships, teams.rounds, teams.duels);
}

