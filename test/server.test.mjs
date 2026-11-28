import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
test("account creation, session isolation, stale moves, logout and saved-match recovery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "optch-test-"));
  const proc = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server.mjs", import.meta.url))],
    {
      env: { ...process.env, GAME_DATA_DIR: dir, PORT: "0", HOST: "127.0.0.1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(async () => {
    const done = once(proc, "exit");
    proc.kill();
    await done;
    await rm(dir, { recursive: true, force: true });
  });
  const [line] = await once(proc.stdout, "data");
  const url = line.toString().match(/http:\/\/[^\s]+/)[0];
  let cookie = "";
  async function api(path, body, session = cookie) {
    const r = await fetch(url + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Cookie: session },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    return { code: r.status, body: await r.json() };
  }
  const g = await api("new", { leader: "ST01-001", seats: 4, revision: 0 });
  assert.equal(g.body.game.players.length, 4);
  const guest = cookie;
  const user = {
    email: "Captain@example.test",
    password: "test-only-table-pass",
  };
  const signup = await api("register", user);
  assert.equal(signup.body.email, "captain@example.test");
  assert.equal(signup.body.revision, 1);
  assert.notEqual(cookie, guest);
  assert.equal((await api("state", null, guest)).body.game, null);
  assert.equal(
    (await api("move", { type: "keep", revision: 1 })).body.revision,
    2,
  );
  assert.equal((await api("move", { type: "end", revision: 1 })).code, 409);
  assert.equal((await api("register", user)).code, 409);
  const authed = cookie;
  await api("logout", {});
  assert.equal((await api("state", null, authed)).body.game, null);
  assert.equal(
    (await api("login", { ...user, password: "invalid-password" })).code,
    401,
  );
  assert.equal((await api("login", user)).body.game.phase, "main");
  const other = await api("cards?q=Monkey&kind=LEADER");
  assert.ok(other.body.total > 1);
});
