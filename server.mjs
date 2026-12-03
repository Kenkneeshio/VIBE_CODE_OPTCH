import {browserCapture,practicePosition,boardEncoder} from "./game-training.mjs";
import {loadNeuralPolicy,neuralChoice,neuralName,isRogerMirror} from "./neural-controller.mjs";
import {searchBudget} from "./opai-search.mjs";
import {observedPosition} from "./astra-observer.mjs";
import {developerRuns,engineVersions} from "./developer-runs.mjs";
import {trainingStatusReader} from "./dual-training-status.mjs";
import {legacySeatControllers, mixedSeats, publicRecordedMove, tableVisibility} from "./match-visibility.mjs";
import { lobbyFor, briefing, waiting, accept, lobbyView, submitThrow, openingResult, applyOpeningWinner } from "./match-lobby.mjs";
import { codexModels, chooseCodexMove, prepareCodex, observeCodexMove } from "./codex-opponent.mjs";
import { createCatalogMatch, catalogDeck, catalogRuleFinding, coverage, localAIVersion } from "./catalog-game.mjs";
import { createTeamMatch, createStoreMatch, restoreMatch } from "./team-match.mjs";
import http from "node:http";
import { marked } from "marked";
import { Admission } from "./admission.mjs";
import { openStore } from "./storage.mjs";
import { stat,open,readFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { isIP } from "node:net";
import { createReadStream, readFileSync, existsSync } from "node:fs";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { supportsBuddyCard } from "./buddy-match.mjs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, move, view } from "./engine.mjs";
import { acceptedCues, engineEventCues, commandCue } from "./public/benchmark-tables/move-assets/move-cues.mjs";
import { baseCode, readDeck, generateDeck } from "./deck-box.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.GAME_DATA_DIR || join(root, "runtime");
const batches=developerRuns(dataDir);
const readDualTraining = trainingStatusReader(dataDir);

if (!existsSync(join(root, "data/cards.json"))) {
  console.error("First import the card catalog. See README.md, First launch.");
  process.exit(1);
}
const cards = JSON.parse(readFileSync(join(root, "data/cards.json"), "utf8"));
let effectAudit;
async function cardEffectEvidence(id) {
  const card = cards[id];
  if (!Object.hasOwn(cards, id)) fail(404, "Unknown card number.");
  const path = join(root, "public/card-effect-audit.json.gz");
  const {mtimeMs,size} = await stat(path);
  const version = mtimeMs + "/" + size;
  if (effectAudit?.version !== version) {
    const rows = readFile(path).then(promisify(gunzip)).then(bytes => JSON.parse(bytes).cards);
    effectAudit = {version,rows};
  }
  const cached = effectAudit;
  let row;
  try { row = (await cached.rows)[id]; }
  catch (error) { if (effectAudit === cached) effectAudit = undefined; throw error; }
  const hash = createHash("sha256").update(card.effect + "\n" + card.trigger).digest("hex");
  if (row?.textHash !== hash) fail(503, "The effect audit needs to be refreshed for this card.");
  return {id, catalogHold: catalogRuleFinding(id), buddySupported: supportsBuddyCard(id), ...row, clauses: row.clauses.map(clause => ({
    ...clause, text: Array.from(card[clause.source]).slice(...clause.span).join(""),
  }))};
}
const decks = JSON.parse(readFileSync(join(root, "data/decks.json"), "utf8"));
const prints = JSON.parse(
  readFileSync(join(root, "data/oppp-print-codes.json"), "utf8"),
);
const practiceIds = [
  ...new Set(
    Object.values(decks).flatMap((d) => [d.leader, ...Object.keys(d.cards)]),
  ),
];
const practice = new Set(practiceIds);
const practiceArt = Object.fromEntries(
  Object.entries(prints).filter(
    ([code]) => code !== baseCode(code) && practice.has(baseCode(code)),
  ),
);
const gameCards = { ...cards };
for (const code of Object.keys(practiceArt))
  gameCards[code] = cards[baseCode(code)];
if (process.env.STORAGE_MODE === "postgres" && !process.env.DATABASE_URL)
  throw Error("DATABASE_URL is required for PostgreSQL.");
const poolSize = Number(process.env.PG_POOL_MAX || 5);
const admission = new Admission(
  poolSize,
  Number(process.env.API_QUEUE_LIMIT ?? 64),
);
const db = await openStore({
  url: process.env.DATABASE_URL,
  dataDir,
  poolSize,
});
const proxyHops = Number(process.env.TRUST_PROXY_HOPS || 0);
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0)
  throw Error("Invalid TRUST_PROXY_HOPS.");
const assetBase = process.env.ASSET_BASE_URL
  ? new URL(process.env.ASSET_BASE_URL)
  : null;
if (
  assetBase &&
  (assetBase.protocol !== "https:" ||
    assetBase.username ||
    assetBase.password ||
    assetBase.search ||
    assetBase.hash)
)
  throw Error("ASSET_BASE_URL must be an HTTPS directory URL.");
const derive = promisify(scrypt);
const tokenHash = (token) => createHash("sha256").update(token).digest("hex");
const lifetime = 30 * 24 * 60 * 60 * 1000;
async function garbageCollect() {
  await db.transaction(async (tx) => {
    if (
      db.postgres &&
      !(
        await tx.one("SELECT pg_try_advisory_xact_lock(1720330002) AS acquired")
      ).acquired
    )
      return;
    await tx.all("DELETE FROM sessions WHERE expires <= ?", Date.now());
    await tx.all("DELETE FROM catalog_matches WHERE owner LIKE 'g:%' AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.owner=catalog_matches.owner)");
    await tx.all("DELETE FROM login_attempts WHERE expires <= ?", Date.now());
    await tx.all(
      "DELETE FROM matches WHERE owner LIKE 'g:%' AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.owner=matches.owner)",
    );
  });
}
await garbageCollect();
const cleanupTimer = setInterval(
  () =>
    garbageCollect().catch((e) =>
      console.error("Session cleanup failed", e.name),
    ),
  3600000,
);
cleanupTimer.unref();
class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function fail(code, message) {
  throw new Failure(code, message);
}
async function session(req, conn = db, lock = false) {
  const token = req.headers.cookie?.match(
    /(?:^|;\s*)table=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  if (!token) return;
  return conn.one(
    "SELECT key,owner FROM sessions WHERE key=? AND expires>?" +
      (lock && db.postgres ? " FOR UPDATE" : ""),
    tokenHash(token),
    Date.now(),
  );
}
async function makeSession(tx, owner = "g:" + randomBytes(18).toString("hex")) {
  const token = randomBytes(32).toString("hex"),
    key = tokenHash(token);
  await tx.all(
    "INSERT INTO sessions(key,owner,expires) VALUES(?,?,?)",
    key,
    owner,
    Date.now() + lifetime,
  );
  return { owner, key, token };
}
function setCookie(res, token) {
  const secure = process.env.COOKIE_SECURE === "1" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `table=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${lifetime / 1000}${secure}`,
  );
}
async function getMatch(owner, conn = db) {
  return (
    owner && conn.one("SELECT revision,state FROM matches WHERE owner=?", owner)
  );
}
async function publicState(s, conn = db) {
  const row = await getMatch(s?.owner, conn);
  const game = row && JSON.parse(row.state);
  const email = s?.owner.startsWith("u:")
    ? (
        await conn.one(
          "SELECT email FROM users WHERE id=?",
          Number(s.owner.slice(2)),
        )
      ).email
    : null;
  return {
    email,
    revision: row?.revision || 0,
    game: game?.players.length === 2 ? view(game, gameCards) : null,
    retiredFormat: !!game && game.players.length !== 2,
  };
}
async function body(req, limit = 8192) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    fail(415, "Send JSON.");
  if (
    req.headers.origin &&
    new URL(req.headers.origin).host !== req.headers.host
  )
    fail(403, "Wrong origin.");
  let size = 0,
    chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, "Request too large.");
    chunks.push(chunk);
  }
  let val;
  try {
    val = JSON.parse(Buffer.concat(chunks));
  } catch {
    fail(400, "Invalid JSON.");
  }
  if (!val || typeof val !== "object" || Array.isArray(val))
    fail(400, "Expected an object.");
  return val;
}
async function throttle(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((v) => v.trim());
  const client = proxyHops && forwarded.at(-proxyHops);
  const key = tokenHash(
    (client && isIP(client) && client) || req.socket.remoteAddress || "unknown",
  );
  const now = Date.now();
  const { hits } = await db.one(
    "INSERT INTO login_attempts(key,hits,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN login_attempts.expires<=? THEN 1 ELSE login_attempts.hits+1 END, expires=CASE WHEN login_attempts.expires<=? THEN excluded.expires ELSE login_attempts.expires END RETURNING hits",
    key,
    now + 600000,
    now,
    now,
  );
  if (hits > 35)
    fail(429, "Too many sign-in attempts. Try again in ten minutes.");
}
function send(res, data) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}
function member(s) {
  if (!s?.owner.startsWith("u:")) fail(401, "Sign in to use your saved decks.");
  return s.owner;
}
function inspectDeck(text) {
  try {
    return readDeck(text, cards, prints, practice);
  } catch (e) {
    fail(400, e.message);
  }
}
async function ownedDeck(tx, s, id) {
  const owner = member(s);
  if (!Number.isSafeInteger(id)) fail(400, "Invalid deck ID.");
  const row = await tx.one(
    "SELECT id,name,list,folder,revision FROM saved_decks WHERE owner=? AND id=?",
    owner,
    id,
  );
  if (!row) fail(404, "Saved deck could not be found.");
  return row;
}
function deckVersion(row, expected) {
  if (row.revision !== expected)
    fail(409, "This deck changed. Reopen it before continuing.");
}
function cachedJSON(value) {
  const body = Buffer.from(JSON.stringify(value));
  return {
    body,
    etag: '"' + createHash("sha256").update(body).digest("hex") + '"',
  };
}
function sendCached(req, res, { body, etag }) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  res.setHeader("ETag", etag);
  if (req.headers["if-none-match"] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  res.end(body);
}
const manualCatalog = cachedJSON(cards);
const manualPage = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Game manuals · OP Sim Game</title>
<link rel="stylesheet" href="/style.css"></head><body><main class="format-manual">
<a href="/#table">← Play</a>
${marked.parse(readFileSync(join(root,"RULES-AND-MECHANICS.md"),"utf8"))}
</main></body></html>`);
const catalogGaps = cachedJSON(coverage(Object.keys(cards)).map(c => ({...c, reviewFinding:catalogRuleFinding(c.id)}))
  .filter(c=>c.errors.length || c.reviewFinding));
const deckOptions = cachedJSON({
  leaders: Object.values(cards)
    .filter((c) => c.kind === "LEADER")
    .map(({ id, name, color }) => ({ id, name, color })),
  names: Object.fromEntries(Object.values(cards).map((c) => [c.id, c.name])),
  printCodes: prints,
});
const neuralPath=join(root,"data/neural/localopaimodelv0/model.json");
const neuralPolicy=existsSync(neuralPath) || existsSync(neuralPath+".gz") ? loadNeuralPolicy(neuralPath) : null;
const rogerList=JSON.parse(readFileSync(join(root,"public/preloaded-decks.json"),"utf8")).find(d=>d.name==="Gol D. Roger");
const rogerDeck=catalogDeck(inspectDeck(rogerList.text));
const canUseNeural=(lobby,version)=>Boolean(neuralPolicy) && isRogerMirror(lobby,rogerDeck,version);
const setup = cachedJSON({
  neuralOpponent:{name:neuralName,available:Boolean(neuralPolicy),deckText:rogerList.text},
  localAIVersion,
  decks,
  practiceArt,
  cards: Object.fromEntries(practiceIds.map((id) => [id, cards[id]])),
  count: Object.keys(cards).length,
});
const searchIndex = Object.values(cards).map((card) => ({
  card,
  text: (card.id + " " + card.name + " " + card.color).toLowerCase(),
}));
async function batchAstraAllowed(req,observer=false){
  if(!(process.env.GAME_CODEX_BIN || (observer && process.env.GAME_OBSERVER_CODEX_BIN)))return false;
  const addr=req.socket.remoteAddress;
  if(["127.0.0.1","::1","::ffff:127.0.0.1"].includes(addr) && !req.headers["x-forwarded-for"])return true;
  return configuredDeveloper(req);
}
async function configuredDeveloper(req){
  if(!process.env.GAME_DEVELOPER_OWNER_EMAIL)return false;
  const user=await session(req);
  if(!user?.owner.startsWith("u:"))return false;
  const row=await db.one("SELECT email FROM users WHERE id=?",Number(user.owner.slice(2)));
  return row?.email?.toLowerCase()===process.env.GAME_DEVELOPER_OWNER_EMAIL.toLowerCase();
}
async function api(req, res, path, url) {
  if (req.method === "GET" && path === "/api/training/dual-history")
    return send(res, await readDualTraining());
  if(path==="/api/developer/options" && req.method==="GET")return send(res,{versions:engineVersions,astraAvailable:await batchAstraAllowed(req),observerAvailable:await batchAstraAllowed(req,true),roundLimit:100});
  if(path==="/api/developer/runs" && req.method==="POST"){
    const input=await body(req,49152);
    if(Array.isArray(input.seats) && input.seats.some(s=>s?.version==="gpt-6.2-astra") && !(await batchAstraAllowed(req)))
      fail(403,"Astra batches require the local desktop or the configured developer account.");
    if(input.seats?.some?.(s=>s?.observer) && !(await batchAstraAllowed(req,true)))fail(403,"Astra observation requires the desktop or the configured developer account.");
    const owner=await session(req)??await db.transaction(tx=>makeSession(tx));
    if(owner.token)setCookie(res,owner.token);
    let run;
    try{run=batches.start(owner.owner,input);}catch(e){fail(e.status??422,e.message);}
    res.statusCode=202;return send(res,run);
  }
  const stopBatch=path.match(/^\/api\/developer\/runs\/([a-f0-9-]+)\/stop$/);
  if(stopBatch && req.method==="POST"){
    await body(req);const owner=await session(req);
    if(!owner || !batches.stop(owner.owner,stopBatch[1]))fail(404,"No active batch with that ID.");
    return send(res,{stopping:true});
  }
  const batchPath=path.match(/^\/api\/developer\/runs\/([a-f0-9-]+)(\/(?:actions|recent))?$/);
  if(batchPath && req.method==="GET"){
    const owner=await session(req),saved=owner && batches.get(owner.owner,batchPath[1]);
    if(!saved)fail(404,"Simulation batch not found.");
    if(!batchPath[2])return send(res,saved.run);
    if(batchPath[2]==="/recent"){
      if(!existsSync(saved.log))return send(res,[]);
      const file=await open(saved.log,"r");
      try{
        const size=(await file.stat()).size,start=Math.max(0,size-65536),buf=Buffer.alloc(size-start);
        const {bytesRead}=await file.read(buf,0,buf.length,start);
        const lines=buf.subarray(0,bytesRead).toString().split("\n");
        if(start)lines.shift();
        lines.pop();
        return send(res,lines.slice(-12).map(line=>JSON.parse(line)));
      }finally{await file.close();}
    }
    if(!existsSync(saved.log))fail(404,"The worker has not written an action log yet.");
    res.setHeader("Content-Type","application/x-ndjson");
    res.setHeader("Content-Disposition",'attachment; filename="opai-'+batchPath[1]+'.ndjson"');
    return pipeline(createReadStream(saved.log),res);
  }
  if(req.method==="GET" && path==="/api/manual-catalog") return sendCached(req,res,manualCatalog);
  if (req.method === "GET" && path === "/api/deck-options")
    return sendCached(req, res, deckOptions);
  if (req.method === "GET" && path === "/api/setup")
    return sendCached(req, res, setup);
  if (req.method !== "GET" && req.method !== "POST")
    fail(405, "Unsupported method.");
  const data = req.method === "POST" ? await body(req, path === "/api/preload-recording" ? 2*1024*1024 : path === "/api/catalog-match/start" ? 48 * 1024 : 8192) : null;
  const turn =
    req.method === "POST" &&
    ["/api/move", "/api/catalog-match/act", "/api/catalog-match/bot"].includes(path) &&
    /(?:^|;\s*)table=[a-f0-9]{64}(?:;|$)/.test(req.headers.cookie || "");
  if (!(await admission.acquire(turn, res))) {
    if (res.destroyed) return;
    res.setHeader("Retry-After", "2");
    fail(503, "The table server is busy. Try again in a moment.");
  }
  try {
    return await handleApi(req, res, path, url, data);
  } finally {
    admission.release(turn);
  }
}
async function beginRecording(tx,owner,format,state) {
  const id=randomBytes(16).toString("hex");
  await tx.all("INSERT INTO recordings(id,owner,format,started,initial) VALUES(?,?,?,?,?)",id,owner,format,Date.now(),JSON.stringify(state));
  return id;
}
async function recordAction(tx,id,event) {
  await tx.all("INSERT INTO recorded_actions(recording,at_ms,event) VALUES(?,?,?)",id,Date.now(),JSON.stringify(event));
}
function caller(req) {return req.headers["x-op-client"]==="browser" ? "human-browser" : "api-client";}
async function loadSeatControllers(saved, conn) {
  if(saved.lobby?.controllers || saved.lobby?.hostControlled || !saved.lobby || !saved.recording)return;
  const entries=await conn.all("SELECT event FROM recorded_actions WHERE recording=? ORDER BY seq LIMIT 32",saved.recording);
  const roles=legacySeatControllers(saved.lobby,entries.map(e=>JSON.parse(e.event)));
  if(roles)saved.lobby.controllers=roles;
  else if(entries.length && JSON.parse(entries[0].event).source==="api-client")saved.lobby.hostControlled=true;
}
function loggedView(match,lobby,developer=false,external=false) {
  const view=match.observe(true);
  const recent=match.trace.slice(-60);
  const log = recent.map(({table, turn, turnSequence, player, action, cues, controller, reason,shortTerm,longTerm,observerNote,strategyChecks},index) => ({
    moveNumber:view.revision-recent.length+index+1, ...(cues?{cues}:{}),
    controller,observerNote,strategyChecks:view.winner?strategyChecks:undefined,reason:view.winner ? reason : undefined,shortTerm:view.winner?shortTerm:undefined,longTerm:view.winner?longTerm:undefined,
    table, turn, turnSequence, action, player: table ? (player === "p1" ? "A" : "B") + table : player
  }));
  return tableVisibility({...view, log},lobby?.controllers,developer,external);
}
async function catalogMatchApi(req, res, path, a) {
  const action = path.slice("/api/catalog-match/".length);
  const projection=new URL(req.url,"http://localhost").searchParams.get("view");
  const developer=projection==="developer" && await configuredDeveloper(req);
  if(projection==="developer" && !developer)fail(403,"Developer view requires the configured developer account.");
  const external=projection==="controller";
  if (req.method === "GET" && action === "coverage")
    return sendCached(req, res, catalogGaps);
  if (req.method === "GET" && ["state","briefing"].includes(action)) {
    const owner = (await session(req))?.owner;
    const row =
      owner &&
      (await db.one("SELECT state FROM catalog_matches WHERE owner=?", owner));
    if (!row) return send(res,null);
    const saved = JSON.parse(row.state);
    await loadSeatControllers(saved,db);
    if(action==="briefing") {
      try {
        const seat=new URL(req.url,"http://localhost").searchParams.get("seat");
        const given=briefing(saved.lobby,seat);
        if(!developer && mixedSeats(saved.lobby.controllers) && saved.lobby.controllers[seat]!=="human" &&
           !(external && saved.lobby.controllers[seat]==="external")) given.plan="";
        return send(res,given);
      }
      catch(e) { fail(400,e.message); }
    }
    return send(res,{...(waiting(saved.lobby) ? lobbyView(saved.lobby,saved.revision) : loggedView(restoreMatch(saved),saved.lobby,developer,external)),controllers:saved.lobby?.controllers,...openingResult(saved.lobby),neuralEligible:canUseNeural(saved.lobby,saved.optionsVersion)});
  }
  if (req.method !== "POST" || !["start", "act", "bot","ready","rps"].includes(action))
    fail(404, "Unknown catalog match action");
  if(a.searchDifficulty!==undefined){
    try{searchBudget(a.searchDifficulty);}catch(e){fail(400,e.message);}
  }
  let modelAction,observerNote,observedCommand, plan=a.plan ?? "";
  const neural=["bot","ready"].includes(action) && a.model===neuralName;
  if(neural && (a.openHand || a.deckOrder || a.knownLife || a.observer || a.searchDifficulty))
    fail(400,"The neural opponent uses standard player visibility and its own move scorer.");
  const externalModel=action==="act" && caller(req)==="api-client" && a.controller==="gpt-6.2-astra";
  if(externalModel && (typeof a.reason!=="string" || !a.reason.trim()))fail(400,"Include the tactical reason for the Astra choice.");
  if (["bot","ready"].includes(action) && a.model && !neural) {
    const owner = (await session(req))?.owner;
    const row = owner && await db.one("SELECT revision,state FROM catalog_matches WHERE owner=?", owner);
    if (!row || row.revision !== a.revision) fail(409, "Reload the saved match.");
    if (!codexModels.includes(a.model)) fail(400, "Unknown Codex model.");
    const saved = JSON.parse(row.state);
    if(action==="bot" && waiting(saved.lobby)) fail(409,"Waiting for players to be ready.");
    const view = restoreMatch(saved).observe();
    if (view.rulesHold) fail(409, view.rulesHold);
    if (view.winner) fail(409, "Match complete.");
    try {
      if(action==="ready") {
        if(!saved.lobby?.ready.includes(a.seat)) plan=await prepareCodex(a.model,briefing(saved.lobby,a.seat));
      } else modelAction = await chooseCodexMove(a.model, view,saved.lobby ? briefing(saved.lobby,view.activePlayer) : undefined);
    }
    catch (e) { fail(422, e.message); }
  }
  if(a.observer){
    if(!(await batchAstraAllowed(req,true)))fail(403,"Astra observation requires the desktop or configured developer account.");
    if(action!=="bot" || a.model || a.observer!=="gpt-6.2-astra")fail(400,"Select OPAI as the controller for Astra coaching.");
    const owner=(await session(req))?.owner;
    const row=owner && await db.one("SELECT revision,state FROM catalog_matches WHERE owner=?",owner);
    if(!row || row.revision!==a.revision)fail(409,"Reload the saved match.");
    const saved=JSON.parse(row.state);
    if(waiting(saved.lobby))fail(409,"Waiting for players to be ready.");
    const preview=restoreMatch(saved),view=preview.observe();
    if(view.winner)fail(409,"Match complete.");
    if(view.legalActions.length>1){
      preview.bot(true,undefined,true,a.openHand!==false,a.deckOrder!==false,a.knownLife!==false,a.searchDifficulty);
      observedCommand=preview.trace.at(-1).command;
      const position=observedPosition(view,observedCommand,preview.trace.at(-1).shortTerm);
      try{observerNote=await observeCodexMove(position);}catch(e){fail(422,e.message);}
    }
  }
  const result = await db.transaction(async (tx) => {
    let s = await session(req, tx, true);
    if (!s && action !== "start") fail(404, "Start a catalog match first.");
    s ||= await makeSession(tx);
    const row = await tx.one(
      "SELECT revision,state FROM catalog_matches WHERE owner=?" +
        (db.postgres ? " FOR UPDATE" : ""),
      s.owner,
    );
    if (
      action === "start" &&
      a.revision !== undefined &&
      (row ? a.revision !== row.revision : a.revision !== null && a.revision !== 0)
    )
      fail(409, "The match changed. Reload the table.");
    if (action !== "start" && (!row || a.revision !== row.revision))
      fail(409, "The match changed. Reload the table.");
    let m, lobby, recording, seat, previousReady, previousView, previousEventCount, throwAccepted, revealed;
    try {
      if (action === "start") {
        const mode = a.format ?? "1v1";
        if (!["1v1", "2v2"].includes(mode) || (a.seats !== undefined && a.seats !== (mode === "2v2" ? 4 : 2)))
          throw Error("Choose 1v1 or 2v2.");
        if (mode === "1v1" && (a.three !== undefined || a.four !== undefined))
          throw Error("A 1v1 duel takes exactly two decks.");
        const lists = (mode === "2v2" ? [a.one, a.two, a.three, a.four] : [a.one, a.two]).map(text=>catalogDeck(inspectDeck(text)));
        lobby=lobbyFor(lists,a.opener);
        if(a.controllers!==undefined){
          const allowed=new Set(["human","external","builtin","coached","fair-local","life-only","open-hand","deck-order",neuralName,...codexModels]);
          if(!Array.isArray(a.controllers) || a.controllers.length!==lobby.seats.length || a.controllers.some(c=>!allowed.has(c)))
            throw Error("Choose a controller for each seat.");
          lobby.controllers=Object.fromEntries(lobby.seats.map((s,i)=>[s,a.controllers[i]]));
        }else if(caller(req)==="api-client")lobby.hostControlled=true;
        const seed = randomBytes(16).toString("hex");
        if(a.ruleset!==undefined && (mode!=="2v2"||!["buddy","store"].includes(a.ruleset)))throw Error("Unknown team ruleset.");
        if(mode==="2v2")lobby.ruleset=a.ruleset??"buddy";
        if(lobby.rps && lobby.ruleset==="store")throw Error("Store 2-on-2 uses an independent coin flip at each table.");
        if(lobby.rps)lobby.rps.seed=seed;
        m = mode === "1v1" ? createCatalogMatch(...lists,seed,"coin") : lobby.ruleset==="store"
          ? createStoreMatch(...lists,seed,a.round,true) : createTeamMatch(...lists,seed);
        const initial = m.snapshot();
        initial.revision = (row?.revision ?? -1) + 1;
        m = restoreMatch(initial);
      } else {
        const saved=JSON.parse(row.state);
        await loadSeatControllers(saved,tx);
        recording=saved.recording ?? await beginRecording(tx,s.owner,saved.format ?? "1v1",saved);
        lobby=saved.lobby;
        previousReady=lobby?.ready?.includes(a.seat);
        m=restoreMatch(saved);
        if(action!=="ready" && action!=="rps"){
          previousView=m.observe();
          const table=previousView.activeTable;
          previousEventCount=(table?saved.tables[table-1]:saved).state?.eventLog?.length;
        }
        seat=action==="ready" || action==="rps" ? a.seat : previousView.activePlayer;
        if(action==="act" && !developer && mixedSeats(lobby?.controllers) &&
           lobby.controllers[seat]!=="human" && !(external && lobby.controllers[seat]==="external"))
          fail(403,"This decision belongs to the assigned controller.");
        if(neural && !canUseNeural(lobby,saved.optionsVersion))fail(400,"Choose the premade Gol D. Roger deck for both players in a new 1v1 match.");
        if(action==="ready") accept(lobby,a.seat,plan);
        else if(action==="rps"){
          if(!lobby?.rps || a.round!==lobby.rps.round || lobby.rps.winner)fail(409,"Reload the opening round.");
          throwAccepted=submitThrow(lobby,a);
          if(throwAccepted && lobby.rps.history.at(-1)?.round===a.round)revealed=lobby.rps.history.at(-1);
          if(revealed?.winner)m=restoreMatch(applyOpeningWinner(lobby,saved));
        }
        else if(waiting(lobby)) fail(409,"Waiting for all players and the countdown.");
        else if(neural){
          modelAction=neuralChoice(m,neuralPolicy.model);
          m.act(a.revision,modelAction.actionId);
        }
        else if (modelAction) m.act(a.revision, modelAction.actionId);
        else if (action === "bot") m.bot(true,undefined,true,a.openHand!==false,a.deckOrder!==false,a.knownLife!==false,a.searchDifficulty);
        else if (a.command) m.command(a.revision, a.command,true);
        else m.act(a.revision, a.actionId);
      }
    } catch (e) {
      fail(e instanceof Failure ? e.code : 400, e.message);
    }
    const snap = m.snapshot();
    if(lobby) snap.lobby=lobby;
    recording ??= await beginRecording(tx,s.owner,snap.format ?? "1v1",snap);
    snap.recording=recording;
    if(revealed?.winner)await tx.all("UPDATE recordings SET initial=? WHERE id=?",JSON.stringify(snap),recording);
    if((action!=="ready" || !previousReady) && (action!=="rps" || throwAccepted)) {
      const entry=["act","bot"].includes(action) ? m.trace.at(-1) : null;
      const model=(["ready","bot"].includes(action) && a.model) || (externalModel && "gpt-6.2-astra");
      const controller=model || (action==="bot" || (action==="rps" && a.automatic) || (action==="ready" && a.controller==="local-ai") ? "local-ai" : caller(req));
      const reason=modelAction?.reason ?? (externalModel ? a.reason.trim().slice(0,600) : entry?.reason);
      const shortTerm=modelAction?.shortTerm ?? (externalModel && typeof a.shortTerm==="string" ? a.shortTerm.slice(0,600) : entry?.shortTerm);
      const longTerm=modelAction?.longTerm ?? (externalModel && typeof a.longTerm==="string" ? a.longTerm.slice(0,600) : entry?.longTerm);
      if(entry){
        const trace=entry.table ? snap.tables[entry.table-1].trace : snap.trace;
        const nextView=m.observe();
        const played=previousView.self?.hand?.find(c=>c.instanceId===entry.command.cardInstanceId);
        const cues=acceptedCues(entry.command,previousView,nextView,seat,cards[played?.cardNumber]?.kind);
        const events=(entry.table?snap.tables[entry.table-1]:snap).state?.eventLog;
        if(events && previousEventCount!=null){
          const seats=entry.table?["A"+entry.table,"B"+entry.table]:
            snap.ruleset==="buddy"?["A1","B1","A2","B2"]:["p1","p2"];
          const resolved=engineEventCues(events.slice(previousEventCount),seats);
          // Authoritative events take precedence over equivalent board differences.
          const families=new Set(resolved.map(c=>c.family));
          const primary=cues[0];
          const supplement=cues.slice(1).filter(c=>!families.has(c.family));
          // An end-turn command can produce several different phase events for the same seat.
          const distinct=resolved.filter(c=>c.family!==primary.family || c.actor!==primary.actor || c.label!==primary.label || c.repeat>1);
          cues.splice(1,cues.length,...distinct,...supplement);
        }
        trace.at(-1).cues=cues;
        if(observerNote && JSON.stringify(entry.command)!==JSON.stringify(observedCommand))fail(409,"OPAI choice changed. Reload the position.");
        Object.assign(trace.at(-1),{controller,reason,shortTerm,longTerm,...(observerNote?{observerNote}:{})});
      }
      await recordAction(tx,recording,{controller,reason,shortTerm,longTerm,...(observerNote?{observerNote}:{}),...(controller==="local-ai"?{version:(entry?.table?snap.tables[entry.table-1]:snap).policyVersion??localAIVersion}:{}),...(neural?{modelSha256:neuralPolicy.sha256}:model?{reasoning:"low"}:{}),
        source:caller(req),seat:seat ?? "host",action,revision:snap.revision,entry,winner:m.observe().winner,
        ...(action==="rps"?{round:a.round,...(revealed?{revealed}:{})}:{})});
    }
    const encoded = JSON.stringify(snap);
    const saved = row
      ? await tx.one("UPDATE catalog_matches SET revision=?,state=? WHERE owner=? AND revision=? RETURNING revision",
        snap.revision, encoded, s.owner, row.revision)
      : await tx.one("INSERT INTO catalog_matches(owner,revision,state) VALUES(?,?,?) ON CONFLICT(owner) DO NOTHING RETURNING revision",
        s.owner, snap.revision, encoded);
    if (!saved) fail(409, "The match changed. Reload the table.");
    const view = waiting(lobby) ? lobbyView(lobby,snap.revision) : loggedView(m,lobby,developer,external);

    return { token: s.token, view: {...view,controllers:lobby?.controllers,...openingResult(lobby),neuralEligible:canUseNeural(lobby,snap.optionsVersion)} };
  });
  if (result.token) setCookie(res, result.token);
  return send(res, result.view);
}
async function handleApi(req, res, path, url, a) {
  if(req.method==="POST" && path==="/api/preload-recording"){
    let replay;
    try{replay=browserCapture(a);}catch(e){fail(400,e.message);}
    // One immutable replay, retried safely when a browser missed the acknowledgement.
    const id=createHash("sha256").update("browser/"+replay.game).digest("hex");
    const initial=JSON.stringify(replay);
    const token=await db.transaction(async tx=>{
      const existing=await tx.one("SELECT initial FROM recordings WHERE id=?",id);
      if(existing){if(existing.initial!==initial)fail(409,"Conflicting browser recording.");return null;}
      const s=await session(req,tx,true)||await makeSession(tx);
      await tx.all("INSERT INTO recordings(id,owner,format,started,initial) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING",id,s.owner,replay.format==="starter-exhibition"?"browser-exhibition":"browser-preload",Date.now(),initial);
      if((await tx.one("SELECT initial FROM recordings WHERE id=?",id)).initial!==initial)fail(409,"Conflicting browser recording.");
      return s.token;
    });
    if(token)setCookie(res,token);
    return send(res,{saved:true});
  }
  if (path.startsWith("/api/catalog-match/")) return catalogMatchApi(req,res,path,a);
  if (req.method === "GET") {
    if(path==="/api/recordings" || path.startsWith("/api/recordings/")){
      const owner=(await session(req))?.owner;
      if(!owner) fail(401,"Start a session first.");
      if(path==="/api/recordings")return send(res,await db.all("SELECT id,format,started FROM recordings WHERE owner=? ORDER BY started DESC",owner));
      const id=path.slice("/api/recordings/".length);
      const record=await db.one("SELECT format,initial FROM recordings WHERE owner=? AND id=?",owner,id);
      if(!record)fail(404,"Unknown recording.");
      if(["browser-preload","browser-exhibition"].includes(record.format)){
        const replay=JSON.parse(record.initial);
        return send(res,replay.moves.map((m,i)=>({...m,seq:i+1,
          controller:m.controller??"programmed",...(i===replay.moves.length-1?{winner:replay.winner}:{})})));
      }
      const events=(await db.all("SELECT seq,at_ms,event FROM recorded_actions WHERE recording=? ORDER BY seq",id)).map(r=>({...JSON.parse(r.event),seq:r.seq,at:r.at_ms}));
      const initial=JSON.parse(record.initial),roles=initial.lobby?.controllers ?? legacySeatControllers(initial.lobby,events);
      const developer=url.searchParams.get("view")==="developer";
      if(developer && !(await configuredDeveloper(req)))fail(403,"Developer view requires the configured developer account.");
      const protect=mixedSeats(roles) && !developer && !events.some(e=>e.winner);
      return send(res,protect?events.map(publicRecordedMove):events);
    }
    if (path === "/api/state")
      return send(res, await publicState(await session(req)));
    if (path === "/api/decks") {
      const rows = await db.all(
        "SELECT id,name,list,folder,revision FROM saved_decks WHERE owner=? ORDER BY id DESC",
        member(await session(req)),
      );
      return send(
        res,
        rows.map(({ list, ...row }) => ({ ...row, ...inspectDeck(list) })),
      );
    }
    if (path === "/api/card-effects")
      return send(res, await cardEffectEvidence(baseCode((url.searchParams.get("id") ?? "").toUpperCase())));
    if (path === "/api/cards") {
      const term = (url.searchParams.get("q") || "")
        .toLowerCase()
        .trim()
        .slice(0, 100);
      const kind = url.searchParams.get("kind"),
        offset = Math.max(
          0,
          Number.parseInt(url.searchParams.get("offset")) || 0,
        );
      const list = searchIndex.filter(
        ({ card, text }) =>
          (!kind || card.kind === kind) && text.includes(term),
      );
      return send(res, {
        total: list.length,
        items: list.slice(offset, offset + 24).map((entry) => entry.card),
      });
    }
    fail(404, "Unknown endpoint.");
  }
  if (path === "/api/decks/generate") {
    try {
      return send(
        res,
        generateDeck(
          a.leader,
          cards,
          prints,
          decks,
          practice,
          a.alternate === true,
        ),
      );
    } catch (e) {
      fail(400, e.message);
    }
  }
  if (path === "/api/decks/inspect") return send(res, inspectDeck(a.text));
  if (path === "/api/register" || path === "/api/login") {
    await throttle(req);
    const email =
      typeof a.email === "string" ? a.email.trim().toLowerCase() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      fail(400, "Enter a valid email address.");
    if (
      typeof a.password !== "string" ||
      a.password.length < 8 ||
      a.password.length > 128
    )
      fail(400, "Use a password of 8–128 characters.");
    const register = path.endsWith("register");
    let user = register
      ? null
      : await db.one("SELECT * FROM users WHERE email=?", email);
    const salt = register
      ? randomBytes(16).toString("hex")
      : user?.salt || "c523799a00918d17c27c90bd88c26fc4";
    const hash = await derive(a.password, salt, 64);
    if (
      !register &&
      (!user || !timingSafeEqual(hash, Buffer.from(user.hash, "hex")))
    )
      fail(401, "Email or password is incorrect.");
    const result = await db.transaction(async (tx) => {
      const previous = await session(req, tx, true);
      if (register) {
        user = await tx.one(
          "INSERT INTO users(email,salt,hash) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id",
          email,
          salt,
          hash.toString("hex"),
        );
        if (!user) fail(409, "This email already has an account. Sign in.");
      }
      const owner = "u:" + user.id;
      if (previous?.owner.startsWith("g:")) {
        await tx.all(
          "INSERT INTO matches(owner,revision,state) SELECT ?,revision,state FROM matches WHERE owner=? ON CONFLICT(owner) DO NOTHING",
          owner,
          previous.owner,
        );
        await tx.all("UPDATE recordings SET owner=? WHERE owner=?",owner,previous.owner);
        await tx.all("INSERT INTO catalog_matches(owner,revision,state) SELECT ?,revision,state FROM catalog_matches WHERE owner=? ON CONFLICT(owner) DO NOTHING",owner,previous.owner);
      }
      if (previous)
        await tx.all("DELETE FROM sessions WHERE key=?", previous.key);
      const current = await makeSession(tx, owner);
      return { token: current.token, state: await publicState(current, tx) };
    });
    setCookie(res, result.token);
    return send(res, result.state);
  }
  if (path === "/api/logout") {
    const s = await session(req);
    if (s) await db.all("DELETE FROM sessions WHERE key=?", s.key);
    res.setHeader(
      "Set-Cookie",
      "table=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
    );
    return send(res, await publicState(null));
  }
  if (
    !["/api/new", "/api/move", "/api/decks/save", "/api/decks/remove"].includes(
      path,
    )
  )
    fail(404, "Unknown endpoint.");
  const result = await db.transaction(async (tx) => {
    const s = await session(req, tx, true);
    if (path.startsWith("/api/decks/"))
      return { state: await changeDeck(tx, s, path, a) };
    return changeMatch(tx, s, path, a, caller(req));
  });
  if (result.token) setCookie(res, result.token);
  return send(res, result.state);
}
async function changeDeck(tx, s, path, a) {
  const owner = member(s);
  const remove = path.endsWith("remove");
  if (
    !remove &&
    (typeof a.name !== "string" || !a.name.trim() || a.name.trim().length > 80)
  )
    fail(400, "Give this deck a name of 1–80 characters.");
  const name = remove ? null : a.name.trim();
  if (a.folder !== undefined && (typeof a.folder !== "string" || a.folder.trim().length > 80))
    fail(400, "Folder names must be 80 characters or fewer.");
  const folder = a.folder?.trim();
  const parsed = remove ? null : inspectDeck(a.text);
  if (!remove && a.id == null) {
    const row = await tx.one(
      "INSERT INTO saved_decks(owner,name,list,folder,revision) VALUES(?,?,?,?,1) RETURNING id,folder,revision",
      owner,
      name,
      parsed.text,
      folder || "",
    );
    return { ...row, name, ...parsed };
  }
  const row = await ownedDeck(tx, s, a.id);
  deckVersion(row, a.revision);
  const updated = remove
    ? await tx.one(
        "DELETE FROM saved_decks WHERE owner=? AND id=? AND revision=? RETURNING id",
        owner,
        a.id,
        a.revision,
      )
    : await tx.one(
        "UPDATE saved_decks SET name=?,list=?,folder=?,revision=revision+1 WHERE owner=? AND id=? AND revision=? RETURNING id, folder, revision",
        name,
        parsed.text,
        folder ?? row.folder,
        owner,
        a.id,
        a.revision,
      );
  if (!updated) fail(409, "This deck changed. Reopen it before continuing.");
  return remove ? { removed: true } : { ...updated, name, ...parsed };
}
async function changeMatch(tx, s, path, a, source) {
  const row = await getMatch(s?.owner, tx),
    revision = row?.revision || 0;
  if (a.revision !== revision)
    fail(409, "Your table changed. The latest position has been loaded.");
  let saved = null;
  if (path === "/api/new" && a.deckId != null) {
    const deck = await ownedDeck(tx, s, a.deckId);
    deckVersion(deck, a.deckRevision);
    saved = inspectDeck(deck.list);
    if (!saved.playable) fail(400, saved.issues.join(" "));
  }
  let game;
  const events=[];
  const moveCues=[];
  try {
    if (path === "/api/new") {
      game = createGame(
        a.seats,
        saved?.leader ?? a.leader,
        gameCards,
        decks,
        saved,
        a.opponents,
      );
    } else {
      if (!row) fail(404, "No saved match.");
      game = JSON.parse(row.state);
      game.recording ??= await beginRecording(tx,s.owner,"practice",game);
      let last;
      const flush=(after)=>{
        if(last) moveCues.push(...acceptedCues(last.command,last.before,after,last.actor));
      };
      move(game,a,gameCards,(seat,command)=>{
        const actor="p"+(seat+1);
        const before=structuredClone(view(game,gameCards));
        flush(before);
        last={command,before,actor};
        events.push({seat:actor,controller:seat===0?source:"local-ai",command,encoder:boardEncoder,features:practicePosition(game,seat,gameCards)});
      });
      flush(view(game,gameCards));
    }
  } catch (e) {
    fail(e instanceof Failure ? e.code : 400, e.message);
  }
  s ||= await makeSession(tx);
  if(path==="/api/new") {
    game.recording=await beginRecording(tx,s.owner,"practice",game);
    events.push({seat:"host",controller:source,command:{type:"start"}});
    moveCues.push(commandCue("start"));
  }
  for(const [i,event] of events.entries())await recordAction(tx,game.recording,{...event,revision:revision+1,
    ...(i===events.length-1 && game.winner!==null?{winner:"p"+(game.winner+1)}:{})});
  const state = JSON.stringify(game);
  const changed =
    revision === 0
      ? await tx.one(
          "INSERT INTO matches(owner,revision,state) VALUES(?,1,?) ON CONFLICT(owner) DO NOTHING RETURNING revision",
          s.owner,
          state,
        )
      : await tx.one(
          "UPDATE matches SET revision=revision+1,state=? WHERE owner=? AND revision=? RETURNING revision",
          state,
          s.owner,
          revision,
        );
  if (!changed)
    fail(409, "Your table changed. The latest position has been loaded.");
  return { token: s.token, state: { ...await publicState(s, tx), moveCues } };
}
const pub = join(root, "public"),
  mime = {
    ".gz": "application/gzip",
    ".html": "text/html; charset=utf-8",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".webp": "image/webp",
    ".png": "image/png",
    ".ico": "image/x-icon",
  };
const server = http.createServer(async (req, res) => {
  try {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' https://oppp.online" +
        (assetBase ? " " + assetBase.origin : "") +
        "; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const url = new URL(req.url, "http://localhost"),
      path = decodeURIComponent(url.pathname);
    if (path.startsWith("/api/")) return await api(req, res, path, url);
    if (req.method !== "GET" && req.method !== "HEAD")
      fail(405, "Unsupported method.");
    if (path === "/training-status.html" && !url.searchParams.has("catalog") &&
        ((await readDualTraining()).runId || !existsSync(join(pub,"training-status.html")))) {
      res.writeHead(302, {Location:"/dual-training.html", "Cache-Control":"no-store"});
      return res.end();
    }
    if (path === "/formats.html" || path === "/manual.html") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      return res.end(req.method === "HEAD" ? undefined : manualPage);
    }
    if (path === "/healthz") {
      await db.one("SELECT 1");
      return send(res, { ready: true });
    }
    const file = resolve(pub, "." + (path === "/" ? "/index.html" : path));
    const front = path.match(
      /^\/(?:art|thumbnails)\/([A-Z0-9]+-[0-9]+(?:AA[0-9]*)?)\.webp$/,
    );
    if (!file.startsWith(pub + sep)) fail(404, "File not found.");
    const code = front?.[1];
    const rulesCard = code && Object.hasOwn(cards, code);
    const knownArt = rulesCard || (code && Object.hasOwn(prints, code));
    if (rulesCard && assetBase) {
      res.writeHead(302, {
        Location: assetBase.href.replace(/\/$/, "") + path,
        "Cache-Control": "public, max-age=300",
      });
      return res.end();
    }
    const info = await stat(file).catch((e) => {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    });
    if (knownArt && !info) {
      res.writeHead(302, {
        Location: !rulesCard && prints[code]
          ? "https://oppp.online" + prints[code]
          : "https://oppp.online/api/card-thumb/" + code.toLowerCase() + ".png",
      });
      return res.end();
    }
    if (!info?.isFile()) fail(404, "File not found.");
    const etag = 'W/"' + info.size + "-" + Math.floor(info.mtimeMs) + '"';
    res.setHeader("ETag", etag);
    res.setHeader(
      "Cache-Control",
      knownArt ? "public, max-age=86400" : "no-cache",
    );
    if (req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      return res.end();
    }
    res.setHeader("Content-Length", info.size);
    res.setHeader(
      "Content-Type",
      mime[extname(file)] || "application/octet-stream",
    );
    if (req.method === "HEAD") return res.end();
    await pipeline(createReadStream(file), res);
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    res.statusCode = e instanceof Failure ? e.code : 500;
    send(res, { error: e instanceof Failure ? e.message : "Server error." });
    if (!(e instanceof Failure)) console.error("Request failed:", e.name);
  }
});
const port = Number(process.env.PORT || 4197),
  host = process.env.HOST || "127.0.0.1";
server.listen(port, host, () =>
  console.log(
    "Grand Line Table ready at http://" + host + ":" + server.address().port,
  ),
);

function shutdown() {
  clearInterval(cleanupTimer);
  server.close(async () => {
    await db.close();
  });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
