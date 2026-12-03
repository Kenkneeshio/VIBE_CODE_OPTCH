import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
test("account creation, session isolation, stale moves, logout and saved-match recovery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "optch-test-"));
  const proc = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server.mjs", import.meta.url))],
    {
      env: {
        ...process.env,
        DATABASE_URL: "",
        STORAGE_MODE: "sqlite",
        GAME_DATA_DIR: dir,
        PORT: "0",
        HOST: "127.0.0.1",
      },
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
  async function readyAll(started) {
    const revision=started.body.revision;
    assert.deepEqual(started.body.legalActions,[]);
    assert.equal((await api("catalog-match/bot",{revision})).code,409);
    for(const seat of started.body.lobby.seats) {
      const r=await api("catalog-match/ready",{revision,seat});
      assert.equal(r.code,200);
    }
    assert.equal((await api("catalog-match/bot",{revision})).code,409);
    await new Promise(resolve=>setTimeout(resolve,2050));
    return (await api("catalog-match/state")).body;
  }
  await t.test("the card inspector serves clause evidence for a rules identity across alternate arts", async () => {
    const {code,body} = await api("card-effects?id=ST01-006AA1");
    assert.equal(code,200);
    assert.equal(body.id,"ST01-006");
    assert.equal(body.buddySupported,true);
    assert.match(body.clauses[0].text,/^\[Blocker\]/);
    assert.ok(body.clauses[0].programPaths.every(path=>Object.hasOwn(body.programs,path)));
    assert.equal((await api("card-effects?id=UNKNOWN")).code,404);
  });
  await t.test("browser uploads deduplicate, reject conflicts and expose actions to their owner",async()=>{
    const replay={game:"1-2-3-4",seed:"starter",p1:"ST01-001",p2:"ST01-001",winner:"p1",useVariant:false,
      moves:[{revision:0,seat:"p1",controller:"human-browser",actionId:"fixture"}]};
    assert.equal((await api("preload-recording",replay)).code,200);
    assert.equal((await api("preload-recording",replay)).code,200);
    assert.equal((await api("preload-recording",{...replay,winner:"p2"})).code,409);
    assert.equal((await api("preload-recording",{...replay,moves:[]})).code,400);
    const list=(await api("recordings")).body;
    assert.equal(list.length,1);
    const route="recordings/"+list[0].id;
    assert.equal((await api(route)).body[0].controller,"human");
    assert.equal((await api(route,undefined,"")).code,401);
    cookie="";
  });
  await t.test("catalog match persists across requests and rejects stale or foreign moves", async () => {
    const a=(await api("decks/generate",{leader:"OP01-031"})).body;
    const b=(await api("decks/generate",{leader:"ST01-001"})).body;
    const started=await api("catalog-match/start",{one:a.text,two:b.text});
    assert.equal(started.code,200);
    started.body=await readyAll(started);
    const command={revision:started.body.revision,actionId:started.body.legalActions[0].actionId};
    assert.equal((await api("catalog-match/state",undefined,"")).body,null);
    const played=await api("catalog-match/act",command);
    assert.equal(played.code,200);
    assert.equal((await api("catalog-match/act",command)).code,409);
    assert.deepEqual((await api("catalog-match/state")).body,played.body);
    const history=(await api("recordings")).body;
    const entries=(await api("recordings/"+history[0].id)).body;
    assert.deepEqual(entries.map(e=>e.action),["start","ready","ready","act"]);
    assert.equal(entries.at(-1).seat,started.body.activePlayer);
    assert.equal(entries.at(-1).entry.command.type,started.body.legalActions[0].command.type);
    assert.equal((await api("recordings/"+history[0].id,undefined,"")).code,401);
  });
  await t.test("neural API supports the premade Roger mirror and enforces standard visibility",async()=>{
    const model="localopaimodelv0";
    const setup=(await api("setup")).body.neuralOpponent;
    assert.equal(setup.name,model);
    assert.equal(setup.available,true);
    const previous=(await api("catalog-match/state")).body;
    assert.equal(previous.neuralEligible,false);
    assert.equal((await api("catalog-match/bot",{revision:previous.revision,model})).code,400);
    const opened=await api("catalog-match/start",{revision:previous.revision,one:setup.deckText,two:setup.deckText});
    assert.equal(opened.body.neuralEligible,true);
    const ready=await readyAll(opened);
    assert.equal(ready.neuralEligible,true);
    for(const extra of [{openHand:true},{knownLife:true},{deckOrder:true},{observer:"gpt-6.2-astra"}]){
      assert.equal((await api("catalog-match/bot",{revision:ready.revision,model,...extra})).code,400);
    }
    const played=await api("catalog-match/bot",{revision:ready.revision,model});
    assert.equal(played.code,200);
    assert.equal(played.body.revision,ready.revision+1);
    assert.equal(played.body.log.at(-1).controller,model);
    const entries=(await api("recordings")).body;
    const recording=(await api("recordings/"+entries[0].id)).body;
    const last=recording.at(-1);
    assert.equal(last.controller,model);
    assert.match(last.modelSha256,/^[a-f0-9]{64}$/);
    assert.ok(ready.legalActions.some(a=>JSON.stringify(a.command)===JSON.stringify(last.entry.command)));
  });
  for (const seats of [3, 4]) assert.equal((await api("new", {leader:"ST01-001",seats,revision:0})).code,400);
  await t.test("team API validates four decks, rejects stale decisions, and preserves both tables", async () => {
    const lists = await (await fetch(url + "/preloaded-decks.json")).json();
    const [one,two,three,four] = lists.map(p=>p.text);
    for (const input of [{format:"ffa",one,two},{format:"2v2",one,two,three},
      {format:"1v1",one,two,three},{format:"2v2",one,two,three:one,four},
      {format:"2v2",one,two,three,four,round:0}])
      assert.equal((await api("catalog-match/start",{...input,ruleset:"store"})).code,400);
    const opened = await api("catalog-match/start",{format:"2v2",ruleset:"store",one,two,three,four,round:2});
    assert.equal(opened.code,200);
    opened.body=await readyAll(opened);
    assert.equal(opened.body.tables[1].points,3);
    assert.equal((await api("catalog-match/start",{format:"2v2",one,two,three,four,revision:null})).code,409);
    const action={revision:opened.body.revision,actionId:opened.body.legalActions[0].actionId};
    const did=await api("catalog-match/act",action);
    assert.equal(did.code,200);
    assert.equal(did.body.activeTable,2);
    assert.equal((await api("catalog-match/act",action)).code,409);
    assert.deepEqual((await api("catalog-match/state")).body,did.body);
    assert.equal((await api("catalog-match/state",null,"")).body,null);
  });
  await t.test("2v2 defaults to one saved Buddy Battle for all four seats",async()=>{
    const ds=await (await fetch(url+"/buddy-decks.json")).json();
    const [one,two,three,four]=ds.map(d=>d.text);
    const start=await api("catalog-match/start",{format:"2v2",one,two,three,four});
    assert.equal(start.code,200);assert.equal(start.body.ruleset,"buddy");
    const v=await readyAll(start);assert.equal(v.players.length,4);assert.equal(v.tables,undefined);
    const move={revision:v.revision,actionId:v.legalActions[0].actionId};
    const did=await api("catalog-match/act",move);assert.equal(did.code,200);
    assert.deepEqual((await api("catalog-match/state")).body,did.body);
    assert.equal((await api("catalog-match/act",move)).code,409);
    const final=await api("catalog-match/act",{revision:did.body.revision,command:{type:"CONCEDE"}});
    assert.match(final.body.winner,/^Team [AB]$/);
  });
  await t.test("retired free-for-all saves stay intact until replaced",async()=>{
    const other = (await api("new",{seats:2,leader:"ST01-001",revision:0},"")).body;
    assert.ok(other.game);
    const sql = new DatabaseSync(join(dir,"table.sqlite"));
    try {
      const row=sql.prepare("SELECT owner,state FROM matches LIMIT 1").get();
      const old=JSON.parse(row.state);
      old.players.push(structuredClone(old.players[1]));
      sql.prepare("UPDATE matches SET state=? WHERE owner=?").run(JSON.stringify(old),row.owner);
      assert.equal((await api("state")).body.retiredFormat,true);
      assert.equal((await api("move",{revision:1,type:"keep"})).code,400);
      assert.equal((await api("new",{revision:1,seats:2,leader:"ST01-001"})).body.game.players.length,2);
    } finally {sql.close();}
    cookie = "";
  });
  const g = await api("new", { leader: "ST01-001", seats: 2, revision: 0 });
  assert.equal(g.body.game.players.length, 2);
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
  await t.test(
    "account decks persist, respect ownership and start independent games with selected printings",
    async () => {
      const generated = (
        await api("decks/generate", { leader: "ST01-001", alternate: true })
      ).body;
      const fields = { name: "My alternate crew", text: generated.text };
      const saved = (await api("decks/save", fields)).body;
      assert.ok(saved.playable);
      assert.match(saved.leaderPrint, /AA/);
      assert.equal((await api("decks/save", fields, "")).code, 401);
      const second = (
        await api("decks/save", { ...fields, name: "Backup crew" })
      ).body;
      assert.equal((await api("decks")).body.length, 2);
      await api(
        "register",
        { email: "test2@example.test", password: "another-test-password" },
        "",
      );
      assert.deepEqual((await api("decks")).body, []);
      for (const [path, data] of [
        ["decks/save", { ...fields, id: saved.id, revision: 1 }],
        ["decks/remove", { id: saved.id, revision: 1 }],
        ["new", { deckId: saved.id, seats: 2, revision: 0 }],
      ]) {
        assert.equal((await api(path, data)).code, 404);
      }
      await api("logout", {});
      await api("login", user);
      assert.equal((await api("decks")).body.length, 2);
      const match = await api("new", {
        deckId: saved.id,
        deckRevision: 1,
        revision: 2,
        seats: 2,
      });
      assert.equal(match.code, 200);
      assert.equal(match.body.game.players[0].leader.card, saved.leaderPrint);
      assert.equal(match.body.game.players[1].leader.card, "OP01-001");
      const edited = await api("decks/save", {
        ...fields,
        id: saved.id,
        revision: 1,
        text: "1xOP18-001",
      });
      assert.equal(edited.body.playable, false);
      assert.equal(
        (await api("decks/save", { ...fields, id: saved.id, revision: 1 }))
          .code,
        409,
      );
      assert.equal(
        (
          await api("new", {
            deckId: saved.id,
            deckRevision: 2,
            revision: 3,
            seats: 2,
          })
        ).code,
        400,
      );
      assert.equal(
        (await api("decks/remove", { id: second.id, revision: 1 })).code,
        200,
      );
      assert.equal(
        (await api("decks/remove", { id: saved.id, revision: 2 })).code,
        200,
      );
      const resumed = await api("move", { type: "keep", revision: 3 });
      assert.equal(resumed.code, 200);
      assert.equal(resumed.body.game.players[0].leader.card, saved.leaderPrint);
    },
  );
});
