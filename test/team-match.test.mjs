import test from "node:test";
import assert from "node:assert/strict";
import { createStoreMatch, restoreMatch } from "../team-match.mjs";
import { decks } from "../scripts/sim-engine.mjs";
const [gunko, franky, spandam, luffy] = Object.values(decks);

test("team formation compares the complete color combination across printings and Leaders", () => {
  const karoo = decks["OP18-001"],
    vivi = decks["EB03-001"];
  assert.throws(
    () => createStoreMatch(karoo, gunko, vivi, spandam, "colors"),
    /Team A/,
  );
  assert.throws(
    () => createStoreMatch(gunko, karoo, franky, karoo, "colors"),
    /Team B/,
  );
  assert.throws(
    () => createStoreMatch(gunko, gunko, franky, franky, "round", 0),
    /Round/,
  );
  assert.equal(
    createStoreMatch(gunko, gunko, franky, franky, "mirror").observe().tables
      .length,
    2,
  );
});

test("table-scoped actions, resumable decisions, score and alternating priority", () => {
  for (const round of [1, 2]) {
    const m = createStoreMatch(
      gunko,
      franky,
      spandam,
      luffy,
      "same-pair",
      round,
    );
    const before = m.observe();
    const initialTable2 = structuredClone(m.snapshot().tables[1]);
    const next = m.act(before.revision, before.legalActions[0].actionId);
    assert.equal(next.activeTable, 2);
    assert.deepEqual(m.snapshot().tables[1], initialTable2);
    assert.throws(
      () => m.act(next.revision, before.legalActions[0].actionId),
      /another table/,
    );
    assert.throws(
      () => m.command(before.revision, { type: "CONCEDE" }),
      /Stale/,
    );
    const resume = restoreMatch(JSON.parse(JSON.stringify(m.snapshot())));
    assert.deepEqual(resume.observe(), next);
    // Independently finish Table 2 with an A win and Table 1 with a B win.
    const wantedLoser = { 1: "A", 2: "B" };
    let o = resume.observe(),
      completed = 0;
    for (let n = 0; !o.winner && n < 100; n++) {
      if (o.activePlayer[0] === wantedLoser[o.activeTable]) {
        resume.command(o.revision, { type: "CONCEDE" });
        completed++;
        o = resume.observe();
        if (completed === 1) {
          assert.equal(o.winner, null);
          assert.equal(o.tables.filter((t) => t.finished).length, 1);
        }
      } else o = resume.bot();
    }
    assert.equal(completed, 2);
    assert.deepEqual(o.score, round === 1 ? { A: 2, B: 3 } : { A: 3, B: 2 });
    assert.equal(o.winner, round === 1 ? "Team B" : "Team A");
    assert.deepEqual(o.legalActions, []);
    assert.throws(() => resume.bot(), /complete/);
    assert.ok(
      resume.trace.every(
        (row, i) => row.sequence === i && [1, 2].includes(row.table),
      ),
    );
  }
});
