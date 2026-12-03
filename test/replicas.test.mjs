import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { migrate } from "../scripts/migrate-sqlite.mjs";
import { requestTable } from "../public/table-request.mjs";

async function startServer(env, running) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server.mjs", import.meta.url))],
    {
      env: {
        ...process.env,
        PORT: "0",
        HOST: "127.0.0.1",
        COOKIE_SECURE: "0",
        TRUST_PROXY_HOPS: "0",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  running.add(child);
  const exit = once(child, "exit").then(([code]) => {
    running.delete(child);
    throw Error("Server exited before ready (" + code + ")");
  });
  child.stderr.on("data", (data) => {
    if (!data.toString().includes("ExperimentalWarning"))
      process.stderr.write(data);
  });
  const [line] = await Promise.race([once(child.stdout, "data"), exit]);
  return { url: line.toString().match(/http:\/\/[^\s]+/)[0], child };
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}
async function api(server, path, data, cookie = "", retryAdmission = false) {
  const send = () => fetch(server.url + "/api/" + path, {
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(6000),
  });
  const response = retryAdmission ? await requestTable(send) : await send();
  return {
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
    body: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}
async function ok(...args) {
  const result = await api(...args);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result;
}

test(
  "SQLite cutover, concurrent PostgreSQL replicas and four-seat traffic",
  { skip: !process.env.TEST_POSTGRES_URL, timeout: 120000 },
  async (t) => {
    const admin = new Client({
      connectionString: process.env.TEST_POSTGRES_URL,
    });
    await admin.connect();
    const schema = "optch_test_" + randomUUID().replaceAll("-", "");
    const dir = await mkdtemp(join(tmpdir(), "optch-migration-"));
    const running = new Set();
    t.after(async () => {
      await Promise.all([...running].map(stop));
      await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await admin.end();
      await rm(dir, { recursive: true, force: true });
    });
    await admin.query("CREATE SCHEMA " + schema);
    const url = new URL(process.env.TEST_POSTGRES_URL);
    url.searchParams.set("options", "-c search_path=" + schema);
    const pgEnv = {
      DATABASE_URL: url.href,
      STORAGE_MODE: "postgres",
      ASSET_BASE_URL: "https://assets.example.test/cards",
    };
    const legacy = await startServer(
      { DATABASE_URL: "", STORAGE_MODE: "sqlite", GAME_DATA_DIR: dir },
      running,
    );
    const user = {
      email: "replicas@example.test",
      password: "migration-test-password",
    };
    const account = (await ok(legacy, "register", user)).cookie;
    const newMatch = { seats: 2, leader: "ST01-001", revision: 0 };
    const guest = (await ok(legacy, "new", newMatch)).cookie;
    await ok(legacy, "new", newMatch, account);
    const generated = (
      await ok(legacy, "decks/generate", {
        leader: "ST01-001",
        alternate: true,
      })
    ).body;
    const deck = { name: "Alternate art crew", text: generated.text };
    const saved = (await ok(legacy, "decks/save", deck, account)).body;
    await stop(legacy.child);
    const source = join(dir, "table.sqlite");
    const counts = await migrate(source, url.href);
    assert.equal(counts.matches, 2);
    await assert.rejects(
      migrate(source, url.href),
      /Destination must be empty/,
    );
    const [a, b] = await Promise.all([
      startServer(pgEnv, running),
      startServer(pgEnv, running),
    ]);
    const replicas = [a, b];
    assert.equal((await fetch(a.url + "/healthz")).status, 200);
    const art = await fetch(a.url + "/art/ST01-001.webp", {
      redirect: "manual",
    });
    assert.equal(
      art.headers.get("location"),
      "https://assets.example.test/cards/art/ST01-001.webp",
    );
    assert.equal((await ok(b, "state", null, account)).body.email, user.email);
    assert.equal(
      (await ok(b, "state", null, guest)).body.game.players.length,
      2,
    );
    assert.equal(
      (await ok(b, "decks", null, account)).body[0].text,
      saved.text,
    );
    const otherSession = (await ok(b, "login", user)).cookie;
    const sessions = [account, otherSession];
    const lists = await (await fetch(a.url + "/preloaded-decks.json")).json();
    const teamStart = { format: "2v2", ruleset: "store", one: lists[0].text, two: lists[1].text,
      three: lists[2].text, four: lists[3].text };
    await t.test("two sessions racing the first team deal retain one opening position", async () => {
      const results = await Promise.all(replicas.map((replica,i) =>
        api(replica, "catalog-match/start", {...teamStart, revision:null}, sessions[i])));
      assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
      const accepted = results.find(r=>r.status===200).body;
      for (const [i, replica] of replicas.entries())
        assert.deepEqual((await ok(replica,"catalog-match/state",null,sessions[i])).body,accepted);
    });
    const afterMigration = (await ok(b, "decks/save", deck, otherSession)).body;
    assert.ok(afterMigration.id > saved.id);
    await ok(b, "register", { ...user, email: "new@example.test" });
    for (const [path, data] of [
      ["move", { type: "keep", revision: 1 }],
      ["decks/save", { ...deck, id: saved.id, revision: 1 }],
    ]) {
      const outcomes = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          api(replicas[i % 2], path, data, sessions[i % 2]),
        ),
      );
      assert.deepEqual(outcomes.map((v) => v.status).sort(), [
        200,
        ...Array(11).fill(409),
      ]);
    }
    assert.equal((await ok(b, "state", null, account)).body.revision, 2);
    await t.test(
      "new-match overflow leaves capacity for an existing turn",
      async () => {
        const limited = await startServer(
          { ...pgEnv, PG_POOL_MAX: "2", API_QUEUE_LIMIT: "2" },
          running,
        );
        const live = (await ok(limited, "new", newMatch)).cookie;
        const lock = new Client({ connectionString: url.href });
        await lock.connect();
        let starts = [];
        try {
          await lock.query("BEGIN");
          const token = guest.slice("table=".length);
          const key = createHash("sha256").update(token).digest("hex");
          assert.equal(
            (
              await lock.query(
                "SELECT key FROM sessions WHERE key=$1 FOR UPDATE",
                [key],
              )
            ).rowCount,
            1,
          );
          starts = Array.from({ length: 10 }, () =>
            api(limited, "new", { ...newMatch, revision: 1 }, guest),
          );
          const overflow = await Promise.race(starts);
          assert.equal(overflow.status, 503);
          assert.equal(overflow.retryAfter, "2");
          assert.equal(
            (await ok(limited, "move", { type: "keep", revision: 1 }, live))
              .body.revision,
            2,
          );
        } finally {
          await lock.query("ROLLBACK");
          await lock.end();
        }
        const outcomes = await Promise.all(starts);
        assert.equal(outcomes.filter((r) => r.status === 200).length, 1);
        assert.ok(outcomes.filter((r) => r.status === 503).length >= 7);
        assert.ok(outcomes.every((r) => [200, 409, 503].includes(r.status)));
        assert.equal(
          (await ok(limited, "state", null, guest)).body.revision,
          2,
        );
        await stop(limited.child);
      },
    );
    const durations = [];
    async function measured(...args) {
      const start = performance.now();
      const value = await ok(...args, true);
      durations.push(performance.now() - start);
      return value;
    }
    const secondsToRun = Number(process.env.SCALE_TEST_SECONDS || 0);
    assert.ok(
      Number.isFinite(secondsToRun) && secondsToRun >= 0 && secondsToRun <= 60,
    );
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 64 }, async (_, i) => {
        const first = replicas[i % 2], second = replicas[(i + 1) % 2];
        let cookie = "", revision;
        do {
          const next = await measured(first, "catalog-match/start", {...teamStart, revision}, cookie);
          cookie ||= next.cookie;
          revision = next.body.revision;
          for(const seat of next.body.lobby.seats)
            await measured(second,"catalog-match/ready",{seat,revision},cookie);
          await new Promise(resolve=>setTimeout(resolve,2050));
          const step = await measured(second, "catalog-match/bot", {revision}, cookie);
          assert.equal(step.body.activeTable, 2);
          const step2 = await measured(first, "catalog-match/bot", {revision:step.body.revision}, cookie);
          revision = step2.body.revision;
          assert.deepEqual((await measured(second, "catalog-match/state", null, cookie)).body, step2.body);
        } while (performance.now() - start < secondsToRun * 1000);
      }),
    );
    const seconds = (performance.now() - start) / 1000;
    durations.sort((a, b) => a - b);
    t.diagnostic(
      "64 concurrent four-seat tables, " +
        durations.length +
        " requests, " +
        Math.round(durations.length / seconds) +
        " requests/s, p95 " +
        Math.ceil(durations[Math.ceil(durations.length * 0.95) - 1]) +
        " ms",
    );
    await ok(a, "logout", {}, account);
    assert.equal((await ok(b, "state", null, account)).body.email, null);
    // 1 migrated registration, 1 login and 1 new registration used this IP.
    const limits = await Promise.all(
      Array.from({ length: 34 }, (_, i) => api(replicas[i % 2], "login", {})),
    );
    assert.equal(limits.filter((v) => v.status === 429).length, 2);
    assert.equal(limits.filter((v) => v.status === 400).length, 32);
    await stop(a.child);
    const resumed = await ok(
      b,
      "move",
      { type: "end", revision: 2 },
      otherSession,
    );
    assert.equal(resumed.body.revision, 3);
  },
);
