import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  createWriteStream,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { gunzipSync, gzipSync } from "node:zlib";
import { createCatalogMatch, hydrate, catalogDeck } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
import { encodeDecision, publicBattle } from "../neural-features.mjs";
import { loadNeuralPolicy, neuralScores } from "../neural-controller.mjs";

const root = process.env.OPAI_GPU_WORK ?? "runtime/training/karoo-gpu-lab-v1";
mkdirSync(root, { recursive: true });
const read = (f) => JSON.parse(readFileSync(f));
const save = (f, obj) => writeFileSync(join(root, f), JSON.stringify(obj));
const cards = read("data/cards.json"),
  keys = Object.keys(cards).sort(),
  ids = new Set(keys),
  numbers = new Map(keys.map((c, i) => [c, i + 1]));
const prints = read("data/oppp-print-codes.json");
const decklist = Object.fromEntries(
  read("public/preloaded-decks.json").map((d) => [
    d.leader,
    catalogDeck(readDeck(d.text, cards, prints, ids)),
  ]),
);
const K = "OP18-001",
  base = loadNeuralPolicy(
    "data/training/karoo-counterfactual-20261202/baseline.json",
  ).model;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const argmax = (xs) => xs.indexOf(Math.max(...xs));
function rng(seed) {
  let n = parseInt(hash(seed).slice(0, 8), 16);
  return () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[j], list[i]] = [list[i], list[j]];
  }
  return list;
}
function basePosition(m, v) {
  return {
    x: encodeDecision(v, publicBattle(m), base.encoderVersion),
    t: [[0, 0, 0, 0, 0, 0, 0, 0]],
    refs: v.legalActions.map(() => [0, 0]),
  };
}
function position(m, v) {
  const x = encodeDecision(v, publicBattle(m), base.encoderVersion),
    t = [[0, 0, 0, 0, 0, 0, 0, 0]],
    refs = new Map();
  function add(c, zone) {
    if (!c) return;
    if (c.instanceId) refs.set(c.instanceId, t.length);
    const d = cards[c.cardNumber];
    assert(d);
    t.push([
      numbers.get(c.cardNumber),
      zone,
      (c.cost ?? d.cost ?? 0) / 10,
      (c.power ?? d.power ?? 0) / 10000,
      (c.counter ?? d.counter ?? 0) / 2000,
      c.don ?? 0,
      +!!c.rested,
      (c.statuses?.length ?? 0) / 4,
    ]);
  }
  for (const [p, z] of [
    [v.self, 1],
    [v.opponent, 7],
  ]) {
    add(p.leader, z);
    for (const c of p.board) add(c, z + 1);
    add(p.stage, z + 2);
    for (const c of p.faceUpLife) add(c, z + 3);
    for (const c of p.trash) add(c, z + 4);
  }
  for (const c of v.self.hand) add(c, 6);
  return {
    x,
    t,
    refs: v.legalActions.map(({ command: c }) => [
      refs.get(
        c.cardInstanceId ?? c.attackerInstanceId ?? c.blockerInstanceId,
      ) ?? 0,
      refs.get(
        c.targetInstanceId ??
          c.counterTargetInstanceId ??
          c.selectedInstanceIds?.[0],
      ) ?? 0,
    ]),
  };
}
let child,
  it,
  remain = Buffer.alloc(0);
async function take(length) {
  while (remain.length < length) {
    const chunk = await it.next();
    if (chunk.done) throw Error("CUDA service stopped");
    remain = Buffer.concat([remain, chunk.value]);
  }
  const r = remain.subarray(0, length);
  remain = remain.subarray(length);
  return r;
}
const metric = { wait: 0, compute: 0, calls: 0, positions: 0 };
async function score(ps, kind) {
  if (!child) {
    child = spawn(
      process.env.OPAI_EVAL_PYTHON ?? "python",
      ["scripts/karoo-gpu-lab.py", "serve"],
      { stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
    );
    it = child.stdout[Symbol.asyncIterator]();
  }
  const n = ps.length,
    a = ps.reduce((s, p) => s + p.x.length, 0),
    t = ps.reduce((s, p) => s + p.t.length, 0);
  const head = Uint32Array.from([
      n,
      a,
      t,
      ["base", "small", "large"].indexOf(kind),
    ]),
    lens = new Int32Array(n * 2),
    x = new Float64Array(a * 272),
    tokens = new Float32Array(t * 8),
    refs = new Int32Array(a * 2);
  let ix = 0,
    ti = 0,
    ri = 0;
  ps.forEach((p, i) => {
    lens.set([p.x.length, p.t.length], i * 2);
    for (const f of p.x) {
      x.set(f, ix);
      ix += 272;
    }
    for (const r of p.refs) {
      refs.set(r, ri);
      ri += 2;
    }
    for (const r of p.t) {
      tokens.set(r, ti);
      ti += 8;
    }
  });
  const start = performance.now();
  for (const b of [head, lens, x, tokens, refs])
    if (!child.stdin.write(Buffer.from(b.buffer)))
      await once(child.stdin, "drain");
  const buf = await take(8 * (1 + a + n));
  metric.calls++;
  metric.positions += n;
  metric.wait += (performance.now() - start) / 1000;
  metric.compute += buf.readDoubleLE(0);
  let off = 8;
  return ps.map((p, i) => ({
    scores: p.x.map(() => {
      const s = buf.readDoubleLE(off);
      off += 8;
      return s;
    }),
    value: buf.readDoubleLE(8 * (1 + a + i)),
  }));
}
function state(g) {
  for (let steps = 0; steps < 2000; steps++) {
    const v = g.m.observe();
    if (v.winner) return null;
    const p = g.m.policyView(v);
    if (p.legalActions.length > 1) return p;
    act(g, p, 0);
  }
  throw Error("Forced action loop");
}
// Construct unknown zones from the public deck lists and the actor's view.
// The sampled identity, simulation RNG and hypothetical instance IDs do not use the real deal seed.
function sampleWorld(m, v, samplingSeed) {
  assert(v.phase === "MAIN" && !v.prompt && !v.battleStep);
  const s = structuredClone(m.snapshot()),
    rand = rng(samplingSeed);
  s.trace = [];
  s.state.eventLog = [];
  delete s.mirrorOrderSeed;
  delete s.opaiMemory;
  s.state.id = samplingSeed;
  s.state.executionContext.seed = samplingSeed;
  s.state.executionContext.trace = {
    gameId: samplingSeed,
    traceId: "hypothetical",
  };
  s.state.executionContext.rngState = Math.floor(rand() * 2 ** 32);
  for (const [i, p] of s.state.players.entries()) {
    const own = v.activePlayer === "p" + (i + 1),
      seen = own ? v.self : v.opponent;
    const counts = { ...s.openLists[i].cards };
    for (const c of [
      ...seen.board,
      ...(seen.stage ? [seen.stage] : []),
      ...seen.trash,
      ...seen.faceUpLife,
      ...(own ? seen.hand : []),
    ])
      counts[c.cardNumber]--;
    // Removed cards can have format-specific visibility; skip these windows upstream.
    const pool = shuffle(
      Object.keys(counts)
        .sort()
        .flatMap((id) => {
          assert(counts[id] >= 0);
          return Array(counts[id]).fill(id);
        }),
      rand,
    );
    let j = 0;
    const next = (zone) => ({
      instanceId: "hyp-" + i + "-" + j++,
      cardId: pool.pop(),
      zone,
      state: "ACTIVE",
      attachedDon: [],
      turnPlayed: null,
      owner: i,
      controller: i,
    });
    p.deck = Array.from({ length: seen.deckCount }, () => next("DECK"));
    if (!own)
      p.hand = Array.from({ length: seen.handCount }, () => next("HAND"));
    p.life = Array.from({ length: seen.lifeCount }, (_, k) => {
      const up = seen.faceUpLife.find((c) => c.position === k + 1);
      if (up)
        return {
          instanceId: "up-" + i + "-" + k,
          cardId: up.cardNumber,
          face: "UP",
        };
      const c = next("LIFE");
      return { instanceId: c.instanceId, cardId: c.cardId, face: "DOWN" };
    });
    assert.equal(pool.length, 0);
  }
  return s;
}
function eligible(g, v, limit = 2) {
  return (
    v.phase === "MAIN" &&
    !v.prompt &&
    !v.battleStep &&
    !g.privateKnowledge &&
    g.searchCount < limit &&
    v.legalActions.some(
      (a) =>
        a.command.type === "DECLARE_ATTACK" || a.command.type === "PLAY_CARD",
    ) &&
    g.m.snapshot().state.players.every((p) => !p.removedFromGame.length)
  );
}
function game(seed, d1 = K, d2 = K) {
  return {
    m: createCatalogMatch(decklist[d1], decklist[d2], seed, "p1", 4, false),
    seed,
    privateKnowledge: false,
    searchCount: 0,
    records: [],
  };
}
function act(g, v, index) {
  const cmd = v.legalActions[index].command;
  // A search/reorder or a private selection can create knowledge absent from a single view.
  if (
    /ARRANGE|SELECT_CARD|SEARCH|REVEAL|ORDER|SELECT_TARGET/.test(cmd.type) ||
    (v.prompt && v.phase !== "PLAYER_CHOICE")
  )
    g.privateKnowledge = true;
  if (cmd.type === "PLAY_CARD" || cmd.type === "ACTIVATE_EFFECT") {
    const source = [...v.self.hand, ...v.self.board, v.self.leader].find(
      (c) => c.instanceId === cmd.cardInstanceId,
    );
    if (
      source &&
      /look at|reveal|top of|top \d|bottom of|to your hand/i.test(
        source.effect ?? "",
      )
    )
      g.privateKnowledge = true;
  }
  g.m.command(v.revision, cmd);
}
async function benchmark() {
  const result = [];
  for (const size of [0, 32, 64, 128, 256]) {
    const count = 256,
      games = Array.from({ length: count }, (_, i) =>
        game("gpu-lab/bench/" + i),
      );
    let decisions = 0,
      checked = 0,
      miss = 0,
      readyTime = 0;
    if (size) await score([basePosition(games[0].m, state(games[0]))], "base");
    const began = performance.now(),
      before = { ...metric };
    for (let off = 0; off < count; off += size || 256) {
      const group = games.slice(off, off + (size || 256));
      for (let ply = 0; ply < 2000; ply++) {
        const ts = performance.now(),
          pending = group.map((g) => ({ g, v: state(g) })).filter((d) => d.v);
        if (!pending.length) break;
        const inputs = pending.map(({ g, v }) => basePosition(g.m, v));
        readyTime += (performance.now() - ts) / 1000;
        const answers = size
          ? await score(inputs, "base")
          : inputs.map((p) => ({ scores: neuralScores(base, p.x) }));
        pending.forEach(({ g, v }, i) => {
          const pick = argmax(answers[i].scores);
          if (size && i === 0 && ply % 8 === 0) {
            checked++;
            miss += Number(pick !== argmax(neuralScores(base, inputs[i].x)));
          }
          act(g, v, pick);
          decisions++;
        });
      }
    }
    const seconds = (performance.now() - began) / 1000;
    const outcomes = games.map((g) => [
      g.m.observe().winner,
      g.m.observe().revision,
    ]);
    assert(outcomes.every((o) => o[0]));
    const digest = hash(JSON.stringify(outcomes));
    const row = {
      size,
      count,
      decisions,
      seconds,
      decisionsPerSecond: decisions / seconds,
      gamesPerHour: (count * 3600) / seconds,
      readySeconds: readyTime,
      serviceWait: metric.wait - before.wait,
      gpuCompute: metric.compute - before.compute,
      checked,
      miss,
      digest,
    };
    result.push(row);
    save("benchmark.json", result);
    console.log(JSON.stringify(row));
    if (size) {
      assert.equal(miss, 0);
      assert.equal(digest, result[0].digest);
    }
  }
}
if (process.argv[2] === "bench") {
  try {
    await benchmark();
  } finally {
    child?.stdin.end();
  }
}
async function branchChoices(roots, { kind, worlds, maxDepth }) {
  // Each candidate gets the identical hypothetical deal in each replicate.
  const forks = [];
  for (const [j, { g, v, indices }] of roots.entries()) {
    const publicKey = hash(
      JSON.stringify([
        v.turn,
        v.activePlayer,
        v.phase,
        v.self.hand.map((c) => c.cardNumber),
        ...[v.self, v.opponent].map((p) => [
          p.leader.cardNumber,
          p.lifeCount,
          p.deckCount,
          p.handCount,
          p.board.map((c) => [c.cardNumber, c.rested, c.don]),
          p.trash.map((c) => c.cardNumber),
        ]),
      ]),
    );
    for (let k = 0; k < worlds; k++) {
      const snap = sampleWorld(g.m, v, "hyp/v1/" + publicKey + "/" + k);
      for (const idx of indices) {
        const m = hydrate(structuredClone(snap));
        m.command(v.revision, v.legalActions[idx].command);
        forks.push({ m, j, k, idx, seat: v.activePlayer });
      }
    }
  }
  for (let depth = 0; depth <= maxDepth; depth++) {
    const live = [];
    for (const f of forks) {
      if (f.utility !== undefined) continue;
      const v = state(f);
      if (!v) {
        f.utility = +(f.m.observe().winner === f.seat);
        continue;
      }
      live.push({ f, v });
    }
    if (!live.length) break;
    for (let offset = 0; offset < live.length; offset += 128) {
      const part = live.slice(offset, offset + 128),
        out = await score(
          part.map(({ f, v }) =>
            (kind === "base" ? basePosition : position)(f.m, v),
          ),
          kind,
        );
      part.forEach(({ f, v }, i) => {
        if (depth === maxDepth) {
          assert(kind !== "base", "Teacher rollout did not finish");
          f.utility =
            v.activePlayer === f.seat ? out[i].value : 1 - out[i].value;
        } else
          f.m.command(
            v.revision,
            v.legalActions[argmax(out[i].scores)].command,
          );
      });
    }
  }
  return roots.map(({ indices }, j) =>
    indices.map((idx) => {
      const sampled = forks.filter((f) => f.j === j && f.idx === idx);
      assert.equal(sampled.length, worlds);
      return sampled.reduce((s, f) => s + f.utility, 0) / worlds;
    }),
  );
}
function topChoices(scores, limit = 2) {
  return scores
    .map((_, i) => i)
    .sort((a, b) => scores[b] - scores[a])
    .slice(0, limit);
}
async function dataset() {
  const stream = createWriteStream(join(root, "training.jsonl"));
  let rows = 0,
    comparisons = 0,
    informative = 0,
    privacyTest = false;
  const write = async (r) => {
    rows++;
    if (!stream.write(JSON.stringify(r) + "\n")) await once(stream, "drain");
  };
  const cohorts = [
    "karoo-mirror-20261201-self",
    "karoo-mirror-20261201-engine",
    "karoo-mirror-20261201-deepseek",
    "karoo-mirror-20261201-astra",
    "deepseek-flash-30-20261201",
  ];
  let plans = [];
  async function flush() {
    if (!plans.length) return;
    const u = await branchChoices(plans, {
      kind: "base",
      worlds: 4,
      maxDepth: 1500,
    });
    for (let i = 0; i < plans.length; i++) {
      const { record, indices } = plans[i];
      comparisons++;
      if (u[i][0] !== u[i][1]) {
        informative++;
        await write({
          ...record,
          choice: indices[argmax(u[i])],
          source: "search",
          alternatives: indices,
          utilities: u[i],
        });
      }
    }
    plans = [];
  }
  for (const cohort of cohorts) {
    const dir = "data/training/" + cohort,
      s = read(join(dir, "schedule.json")),
      games = read(join(dir, "results.json")).games;
    for (const [i, gameRow] of games.entries()) {
      const deck = catalogDeck(readDeck(s.decks[i].text, cards, prints, ids)),
        seed = s.games[i].seed;
      const g = {
        m: createCatalogMatch(
          deck,
          deck,
          seed,
          s.first,
          s.optionsVersion,
          s.identicalOrder,
        ),
        privateKnowledge: false,
        searchCount: 0,
      };
      const events = gunzipSync(
        readFileSync(join(dir, "game-" + (i + 1) + ".jsonl.gz")),
      )
        .toString()
        .trim()
        .split("\n")
        .map(JSON.parse);
      for (const e of events) {
        const original = g.m.observe(),
          v = g.m.policyView(original);
        const idx = v.legalActions.findIndex(
          (a) => JSON.stringify(a.command) === JSON.stringify(e.command),
        );
        if (idx >= 0 && v.legalActions.length > 1) {
          const p = position(g.m, v);
          const record = {
            ...p,
            group: seed,
            held: s.auditSeeds?.includes(seed) ?? false,
            choice: idx,
            win: +(v.activePlayer === gameRow.winnerSeat),
            source: e.source,
          };
          await write(record);
          if (
            deck.leader === K &&
            eligible(g, v) &&
            g.searchCount === 0 &&
            v.turn > 1
          ) {
            const indices = topChoices(neuralScores(base, p.x));
            if (indices[0] !== idx) indices[1] = idx;
            const saved = { m: hydrate(structuredClone(g.m.snapshot())) };
            g.searchCount++;
            if (!privacyTest) {
              const altered = structuredClone(g.m.snapshot());
              for (const [pi, player] of altered.state.players.entries()) {
                player.deck.reverse();
                if ("p" + (pi + 1) !== v.activePlayer) player.hand.reverse();
                for (const card of player.life)
                  if (card.face !== "UP") card.cardId = "irrelevant";
              }
              const a = sampleWorld(g.m, v, "invariance"),
                b = sampleWorld(hydrate(altered), v, "invariance");
              assert.deepEqual(a.state.players, b.state.players);
              privacyTest = true;
            }
            plans.push({ g: saved, v, indices, record });
            if (plans.length >= 12) await flush();
          }
        }
        if (idx >= 0) act(g, v, idx);
        else {
          g.privateKnowledge = true;
          g.m.command(original.revision, e.command);
        }
      }
      assert.equal(g.m.observe().winner, gameRow.winnerSeat);
    }
    await flush();
    console.log(cohort, rows, comparisons, informative);
  }
  stream.end();
  await once(stream, "finish");
  assert(privacyTest && informative > 0);
  save("data.json", { rows, comparisons, informative, privacyTest, worlds: 4 });
}
async function arena() {
  const fit = read(join(root, "fit.json")),
    kind =
      fit.models.large.heldLoss < fit.models.small.heldLoss ? "large" : "small";
  const jobs = [],
    decks = [K, "OP06-022", "OP11-041", "OP18-021"];
  for (const leader of decks)
    for (let i = 0; i < (leader === K ? 100 : 12); i++)
      for (const seat of ["p1", "p2"]) {
        const seed =
          "3090-final-exam/" +
          (process.env.OPAI_GPU_EXAM_ID ?? "v1") +
          "/" +
          leader +
          "/" +
          i;
        for (const version of [
          ...(leader === K ? [] : ["base"]),
          "small-greedy",
          "large-greedy",
          "small-search",
          "large-search",
        ]) {
          jobs.push({ seed, leader, seat, version });
        }
      }
  const results = [];
  const replayDir = join(root, "exam-replays");
  mkdirSync(replayDir, { recursive: true });
  for (let offset = 0; offset < jobs.length; offset += 96) {
    const group = jobs.slice(offset, offset + 96).map((j) => ({
      ...game(
        j.seed,
        j.seat === "p1" ? K : j.leader,
        j.seat === "p2" ? K : j.leader,
      ),
      ...j,
      overrides: 0,
    }));
    for (let ply = 0; ply < 2000; ply++) {
      const pending = group.map((g) => ({ g, v: state(g) })).filter((r) => r.v);
      if (!pending.length) break;
      for (const policy of ["base", "small", "large"]) {
        const part = pending.filter(
          ({ g, v }) =>
            (g.seat === v.activePlayer ? g.version.split("-")[0] : "base") ===
            policy,
        );
        if (!part.length) continue;
        const answers = await score(
          part.map(({ g, v }) =>
            (policy === "base" ? basePosition : position)(g.m, v),
          ),
          policy,
        );
        const windows = [];
        part.forEach((r, i) => {
          r.pick = argmax(answers[i].scores);
          if (
            r.g.version === policy + "-search" &&
            eligible(r.g, r.v) &&
            r.v.turn >= 2
          ) {
            const indices = topChoices(answers[i].scores);
            if (
              answers[i].scores[indices[0]] - answers[i].scores[indices[1]] <=
              2
            ) {
              r.indices = indices;
              windows.push(r);
              r.g.searchCount++;
            }
          }
        });
        if (windows.length) {
          const u = await branchChoices(windows, {
            kind: policy,
            worlds: 4,
            maxDepth: 6,
          });
          windows.forEach((r, i) => {
            if (u[i][1] > u[i][0] + 0.035) {
              r.pick = r.indices[1];
              r.g.overrides++;
            }
            r.g.records.push({
              revision: r.v.revision,
              seat: r.v.activePlayer,
              indices: r.indices,
              utilities: u[i],
              picked: r.pick,
            });
          });
        }
        part.forEach((r) => act(r.g, r.v, r.pick));
      }
    }
    assert(group.every((g) => g.m.observe().winner));
    writeFileSync(
      join(replayDir, `${offset}.jsonl.gz`),
      gzipSync(
        group
          .map((g) =>
            JSON.stringify({
              seed: g.seed,
              leader: g.leader,
              seat: g.seat,
              version: g.version,
              winner: g.m.observe().winner,
              actions: g.m.trace,
              search: g.records,
            }),
          )
          .join("\n") + "\n",
      ),
    );
    results.push(
      ...group.map((g) => ({
        seed: g.seed,
        leader: g.leader,
        seat: g.seat,
        version: g.version,
        win: g.m.observe().winner === g.seat,
        turn: g.m.observe().turn,
        searches: g.searchCount,
        overrides: g.overrides,
      })),
    );
    save("arena.json", {
      kind,
      complete: results.length === jobs.length,
      expected: jobs.length,
      games: results,
    });
    console.log("Exam games", results.length, "/", jobs.length);
  }
}
if (["dataset", "arena"].includes(process.argv[2])) {
  try {
    if (process.argv[2] === "dataset") await dataset();
    else await arena();
  } finally {
    child?.stdin.end();
  }
}

if (process.argv[2] === "verify") {
  const table = read(join(root, "arena.json"));
  assert(table.complete);
  let verified = 0,
    afterSearch = 0,
    decisionsCompared = 0,
    disagreements = 0;
  const byAction = new Map();
  for (let offset = 0; offset < table.games.length; offset += 96) {
    const rows = gunzipSync(
      readFileSync(join(root, "exam-replays", offset + ".jsonl.gz")),
    )
      .toString()
      .trim()
      .split("\n")
      .map(JSON.parse);
    for (const row of rows) {
      const record = table.games[verified++],
        g = game(
          row.seed,
          row.seat === "p1" ? K : row.leader,
          row.seat === "p2" ? K : row.leader,
        );
      assert.deepEqual(
        [row.seed, row.seat, row.version, row.leader],
        [record.seed, record.seat, record.version, record.leader],
      );
      for (const e of row.actions) {
        if (
          row.version === table.kind + "-search" &&
          row.leader === K &&
          row.seat === e.player
        ) {
          const v = g.m.policyView(g.m.observe());
          if (v.legalActions.length > 1) {
            const scores = neuralScores(base, basePosition(g.m, v).x);
            const picked = v.legalActions.findIndex(
              (a) => JSON.stringify(a.command) === JSON.stringify(e.command),
            );
            assert(picked >= 0);
            decisionsCompared++;
            const old = argmax(scores);
            if (old !== picked) {
              disagreements++;
              const label =
                v.legalActions[old].command.type + " → " + e.command.type;
              byAction.set(label, (byAction.get(label) ?? 0) + 1);
            }
          }
        }
        g.m.command(e.revision, e.command);
      }
      const result = g.m.observe();
      assert.equal(result.winner, row.winner);
      assert.equal(result.turn, record.turn);
      assert.equal(record.win, result.winner === row.seat);
      assert.equal(row.search.length, record.searches);
      afterSearch += row.search.length;
    }
  }
  assert.equal(verified, table.expected);
  let parityMenus = 0,
    privateWorldsChecked = 0;
  const matches = Array.from({ length: 16 }, (_, n) =>
    game("gpu-policy-parity/" + n),
  );
  try {
    for (let ply = 0; ply < 2000; ply++) {
      const live = matches.map((g) => ({ g, v: state(g) })).filter((r) => r.v);
      if (!live.length) break;
      const inputs = live.map(({ g, v }) => basePosition(g.m, v)),
        answers = await score(inputs, "base");
      live.forEach(({ g, v }, i) => {
        const pick = argmax(neuralScores(base, inputs[i].x));
        assert.equal(argmax(answers[i].scores), pick);
        parityMenus++;
        if (eligible(g, v) && privateWorldsChecked < 12) {
          const altered = structuredClone(g.m.snapshot());
          altered.state.id = "different-private-game";
          altered.state.executionContext.rngState = 999;
          for (const [n, p] of altered.state.players.entries()) {
            for (const c of [
              ...p.deck,
              ...("p" + (n + 1) === v.activePlayer ? [] : p.hand),
              ...p.life.filter((c) => c.face !== "UP"),
            ]) {
              c.cardId = "masked";
              c.instanceId = "masked";
            }
          }
          assert.deepEqual(
            sampleWorld(g.m, v, "same-public-root"),
            sampleWorld(hydrate(altered), v, "same-public-root"),
          );
          privateWorldsChecked++;
        }
        act(g, v, pick);
      });
    }
  } finally {
    child?.stdin.end();
  }
  assert(
    matches.every((g) => g.m.observe().winner) && privateWorldsChecked > 0,
  );
  save("replay-verification.json", {
    verified,
    afterSearch,
    parityMenus,
    privateWorldsChecked,
    decisionsCompared,
    disagreements,
    byAction: Object.fromEntries([...byAction].sort((a, b) => b[1] - a[1])),
  });
  console.log("Verified", verified, "terminal replays");
}

if (process.argv[2] === "limits") {
  try {
    const { compareBudgets } = await import("./karoo-search-limits.mjs");
    await compareBudgets({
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
    });
  } finally {
    child?.stdin.end();
  }
}
