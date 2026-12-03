import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// Compare search budgets with the same frozen card-aware policy on both schedules.
export async function compareBudgets({
  game,
  state,
  act,
  basePosition,
  position,
  score,
  branchChoices,
  eligible,
  topChoices,
  argmax,
}) {
  const checkpoint = "data/training/karoo-gpu-lab-20261202";
  const archive = JSON.parse(readFileSync(join(checkpoint, "results.json")));
  assert.equal(
    createHash("sha256")
      .update(readFileSync(join(checkpoint, "large.pt")))
      .digest("hex"),
    archive.checkpoints.large,
  );
  process.env.OPAI_GPU_WORK = checkpoint;
  const out = process.env.OPAI_SEARCH_REPORT ?? "runtime/training/karoo-search-knowledge-v2";
  mkdirSync(out, { recursive: true });
  const configs = {
    original: { width: 2, worlds: 4, maxDepth: 6, limit: 2 },
    expanded: { width: 3, worlds: 8, maxDepth: 12, limit: 6 },
  };
  const results = {};
  for (const [name, config] of Object.entries(configs)) {
    const rows = [],
      traces = [];
    const totals = {
      mainChoices: 0,
      privateHistory: 0,
      reachedLimit: 0,
      otherIneligible: 0,
      wideScoreGap: 0,
      searched: 0,
      changed: 0,
    };
    let searchSeconds = 0;
    const start = performance.now();
    for (let offset = 0; offset < 100; offset += 20) {
      const games = [];
      for (let i = offset; i < offset + 20; i++)
        for (const seat of ["p1", "p2"]) {
          const seed = "karoo-budget-pilot-v1/" + i;
          games.push({ ...game(seed), seat });
        }
      for (let ply = 0; ply < 2000; ply++) {
        const live = games.map((g) => ({ g, v: state(g) })).filter((r) => r.v);
        if (!live.length) break;
        for (const kind of ["large", "base"]) {
          const part = live.filter(
            ({ g, v }) => (v.activePlayer === g.seat) === (kind === "large"),
          );
          if (!part.length) continue;
          const answers = await score(
            part.map(({ g, v }) =>
              (kind === "large" ? position : basePosition)(g.m, v),
            ),
            kind,
          );
          const windows = [];
          part.forEach((r, i) => {
            const { g, v } = r;
            const scores = answers[i].scores;
            r.pick = argmax(scores);
            if (
              kind === "base" ||
              v.turn < 2 ||
              v.phase !== "MAIN" ||
              v.prompt ||
              v.battleStep
            )
              return;
            totals.mainChoices++;
            if (g.privateKnowledge || g.knowledge?.[v.activePlayer==="p1"?0:1].blocked) {
              totals.privateHistory++;
              return;
            }
            if (g.searchCount >= config.limit) {
              totals.reachedLimit++;
              return;
            }
            if (!eligible(g, v, config.limit)) {
              totals.otherIneligible++;
              return;
            }
            r.indices = topChoices(scores, config.width);
            if (scores[r.indices[0]] - scores[r.indices[1]] > 2) {
              totals.wideScoreGap++;
              return;
            }
            windows.push(r);
            g.searchCount++;
            totals.searched++;
          });
          if (windows.length) {
            const t = performance.now();
            const utilities = await branchChoices(windows, { kind, ...config });
            searchSeconds += (performance.now() - t) / 1000;
            windows.forEach((r, i) => {
              const values = utilities[i],
                best = argmax(values);
              if (values[best] > values[0] + 0.035) {
                r.pick = r.indices[best];
                totals.changed++;
              }
              r.g.records.push({
                revision: r.v.revision,
                indices: r.indices,
                values,
                picked: r.pick,
              });
            });
          }
          part.forEach((r) => act(r.g, r.v, r.pick));
        }
      }
      for (const g of games) {
        const winner = g.m.observe().winner;
        assert(winner);
        const check = game(g.seed);
        for (const entry of g.m.trace)
          check.m.command(entry.revision, entry.command);
        assert.equal(check.m.observe().winner, winner);
        rows.push({
          seed: g.seed,
          seat: g.seat,
          win: winner === g.seat,
          searches: g.searchCount,
        });
        traces.push(
          JSON.stringify({
            seed: g.seed,
            seat: g.seat,
            winner,
            actions: g.m.trace,
            search: g.records,
          }),
        );
      }
      console.log(name, rows.length, "/ 200 games");
    }
    writeFileSync(
      join(out, name + ".jsonl.gz"),
      gzipSync(traces.join("\n") + "\n"),
    );
    results[name] = {
      config,
      totals,
      rows,
      searchSeconds,
      wallSeconds: (performance.now() - start) / 1000,
      wins: rows.filter((r) => r.win).length,
    };
  }
  const deltas = new Map();
  results.original.rows.forEach((a, i) => {
    const b = results.expanded.rows[i];
    assert.equal(a.seed, b.seed);
    assert.equal(a.seat, b.seat);
    deltas.set(
      a.seed,
      (deltas.get(a.seed) ?? 0) + Number(b.win) - Number(a.win),
    );
  });
  const changes = [...deltas.values()];
  const paired = {
    better: changes.filter((d) => d > 0).length,
    tied: changes.filter((d) => d === 0).length,
    worse: changes.filter((d) => d < 0).length,
  };
  const summary = {
    checkpoint: archive.checkpoints.large,
    baseline: archive.baselineSHA256,
    paired,
    results,
  };
  writeFileSync(join(out, "results.json"), JSON.stringify(summary, null, 2));
  console.log("Paired deal differences", paired);
}
