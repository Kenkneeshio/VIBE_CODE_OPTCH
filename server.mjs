import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, move, view } from "./engine.mjs";
import { baseCode, readDeck, generateDeck } from "./deck-box.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.GAME_DATA_DIR || join(root, "runtime");
mkdirSync(dataDir, { recursive: true });
if (!existsSync(join(root, "data/cards.json"))) {
  console.error("First import the card catalog. See README.md, First launch.");
  process.exit(1);
}
const cards = JSON.parse(readFileSync(join(root, "data/cards.json"), "utf8"));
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
const db = new DatabaseSync(join(dataDir, "table.sqlite"));
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS matches(owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS saved_decks(id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, name TEXT NOT NULL, list TEXT NOT NULL, revision INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS saved_decks_owner ON saved_decks(owner);`);
const query = (sql) => db.prepare(sql);
const derive = promisify(scrypt);
const tokenHash = (token) => createHash("sha256").update(token).digest("hex");
const lifetime = 30 * 24 * 60 * 60 * 1000;
const garbageCollect = () => {
  db.exec("DELETE FROM sessions WHERE expires <= " + Date.now());
  db.exec(
    "DELETE FROM matches WHERE owner LIKE 'g:%' AND owner NOT IN (SELECT owner FROM sessions)",
  );
};
garbageCollect();
setInterval(garbageCollect, 3600000).unref();
class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function fail(code, message) {
  throw new Failure(code, message);
}
function session(req) {
  const token = req.headers.cookie?.match(
    /(?:^|;\s*)table=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  if (!token) return;
  return query("SELECT key,owner FROM sessions WHERE key=? AND expires>?").get(
    tokenHash(token),
    Date.now(),
  );
}
function makeSession(res, owner = "g:" + randomBytes(18).toString("hex")) {
  const token = randomBytes(32).toString("hex"),
    key = tokenHash(token);
  query("INSERT INTO sessions VALUES(?,?,?)").run(
    key,
    owner,
    Date.now() + lifetime,
  );
  const secure = process.env.COOKIE_SECURE === "1" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `table=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${lifetime / 1000}${secure}`,
  );
  return { owner, key };
}
function getMatch(owner) {
  return (
    owner &&
    query("SELECT revision,state FROM matches WHERE owner=?").get(owner)
  );
}
function publicState(s) {
  const row = getMatch(s?.owner);
  const email = s?.owner.startsWith("u:")
    ? query("SELECT email FROM users WHERE id=?").get(Number(s.owner.slice(2)))
        .email
    : null;
  return {
    email,
    revision: row?.revision || 0,
    game: row ? view(JSON.parse(row.state), gameCards) : null,
  };
}
async function body(req) {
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
    if (size > 8192) fail(413, "Request too large.");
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
const attempts = new Map();
setInterval(() => {
  for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
}, 60000).unref();
function throttle(key) {
  let entry = attempts.get(key);
  if (!entry || entry.until < Date.now()) {
    entry = { n: 0, until: Date.now() + 600000 };
    attempts.set(key, entry);
  }
  if (++entry.n > 35)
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
function ownedDeck(s, id) {
  const owner = member(s);
  if (!Number.isSafeInteger(id)) fail(400, "Invalid deck ID.");
  const row = query(
    "SELECT id,name,list,revision FROM saved_decks WHERE owner=? AND id=?",
  ).get(owner, id);
  if (!row) fail(404, "Saved deck could not be found.");
  return row;
}
function deckVersion(row, expected) {
  if (row.revision !== expected)
    fail(409, "This deck changed. Reopen it before continuing.");
}
async function api(req, res, path, url) {
  let s = session(req);
  if (req.method === "GET") {
    if (path === "/api/state") return send(res, publicState(s));
    if (path === "/api/decks") {
      const rows = query(
        "SELECT id,name,list,revision FROM saved_decks WHERE owner=? ORDER BY id DESC",
      ).all(member(s));
      return send(
        res,
        rows.map(({ list, ...row }) => ({ ...row, ...inspectDeck(list) })),
      );
    }
    if (path === "/api/deck-options")
      return send(res, {
        leaders: Object.values(cards)
          .filter((c) => c.kind === "LEADER")
          .map(({ id, name, color }) => ({ id, name, color })),
        names: Object.fromEntries(
          Object.values(cards).map((c) => [c.id, c.name]),
        ),
        printCodes: prints,
      });
    if (path === "/api/setup")
      return send(res, {
        decks,
        practiceArt,
        cards: Object.fromEntries(practiceIds.map((id) => [id, cards[id]])),
        count: Object.keys(cards).length,
      });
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
      const list = Object.values(cards).filter(
        (c) =>
          (!kind || c.kind === kind) &&
          (c.id + " " + c.name + " " + c.color).toLowerCase().includes(term),
      );
      return send(res, {
        total: list.length,
        items: list.slice(offset, offset + 24),
      });
    }
    fail(404, "Unknown endpoint.");
  }
  if (req.method !== "POST") fail(405, "Unsupported method.");
  const a = await body(req);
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
  if (path === "/api/decks/save") {
    const owner = member(s);
    if (
      typeof a.name !== "string" ||
      !a.name.trim() ||
      a.name.trim().length > 80
    )
      fail(400, "Give this deck a name of 1–80 characters.");
    const name = a.name.trim(),
      parsed = inspectDeck(a.text);
    let id = a.id,
      revision = 1;
    if (id == null) {
      id = Number(
        query(
          "INSERT INTO saved_decks(owner,name,list,revision) VALUES(?,?,?,1)",
        ).run(owner, name, parsed.text).lastInsertRowid,
      );
    } else {
      const row = ownedDeck(s, id);
      deckVersion(row, a.revision);
      revision = row.revision + 1;
      query(
        "UPDATE saved_decks SET name=?,list=?,revision=? WHERE owner=? AND id=?",
      ).run(name, parsed.text, revision, owner, id);
    }
    return send(res, { id, name, revision, ...parsed });
  }
  if (path === "/api/decks/remove") {
    const row = ownedDeck(s, a.id);
    deckVersion(row, a.revision);
    query("DELETE FROM saved_decks WHERE owner=? AND id=?").run(s.owner, a.id);
    return send(res, { removed: true });
  }
  if (path === "/api/register" || path === "/api/login") {
    throttle(req.socket.remoteAddress);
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
    let user = query("SELECT * FROM users WHERE email=?").get(email);
    if (path.endsWith("register")) {
      const salt = randomBytes(16).toString("hex"),
        hash = (await derive(a.password, salt, 64)).toString("hex");
      const result = query(
        "INSERT OR IGNORE INTO users(email,salt,hash) VALUES(?,?,?)",
      ).run(email, salt, hash);
      if (!result.changes)
        fail(409, "This email already has an account. Sign in.");
      user = { id: result.lastInsertRowid };
    } else {
      const actual = await derive(
        a.password,
        user?.salt || "c523799a00918d17c27c90bd88c26fc4",
        64,
      );
      if (!user || !timingSafeEqual(actual, Buffer.from(user.hash, "hex")))
        fail(401, "Email or password is incorrect.");
    }
    const owner = "u:" + user.id;
    db.exec("BEGIN");
    try {
      if (s?.owner.startsWith("g:") && !getMatch(owner))
        query("UPDATE matches SET owner=? WHERE owner=?").run(owner, s.owner);
      if (s) query("DELETE FROM sessions WHERE key=?").run(s.key);
      s = makeSession(res, owner);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return send(res, publicState(s));
  }
  if (path === "/api/logout") {
    if (s) query("DELETE FROM sessions WHERE key=?").run(s.key);
    res.setHeader(
      "Set-Cookie",
      "table=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
    );
    return send(res, publicState(null));
  }
  if (path !== "/api/new" && path !== "/api/move")
    fail(404, "Unknown endpoint.");
  const row = getMatch(s?.owner),
    revision = row?.revision || 0;
  if (a.revision !== revision)
    fail(409, "Your table changed. The latest position has been loaded.");
  let game;
  try {
    if (path === "/api/new") {
      let saved = null;
      if (a.deckId != null) {
        const row = ownedDeck(s, a.deckId);
        deckVersion(row, a.deckRevision);
        saved = inspectDeck(row.list);
        if (!saved.playable) fail(400, saved.issues.join(" "));
      }
      game = createGame(
        a.seats,
        saved?.leader ?? a.leader,
        gameCards,
        decks,
        saved,
      );
    } else {
      if (!row) fail(404, "No saved match.");
      game = JSON.parse(row.state);
      move(game, a, gameCards);
    }
  } catch (e) {
    fail(e instanceof Failure ? e.code : 400, e.message);
  }
  s ||= makeSession(res);
  query(
    "INSERT INTO matches VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,state=excluded.state",
  ).run(s.owner, revision + 1, JSON.stringify(game));
  return send(res, publicState(s));
}
const pub = join(root, "public"),
  mime = {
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
      "default-src 'self'; img-src 'self' https://oppp.online; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const url = new URL(req.url, "http://localhost"),
      path = decodeURIComponent(url.pathname);
    if (path.startsWith("/api/")) return await api(req, res, path, url);
    if (req.method !== "GET" && req.method !== "HEAD")
      fail(405, "Unsupported method.");
    const file = resolve(pub, "." + (path === "/" ? "/index.html" : path));
    const front = path.match(
      /^\/(?:art|thumbnails)\/([A-Z0-9]+-[0-9]+)\.webp$/,
    );
    if (front && !existsSync(file) && Object.hasOwn(cards, front[1])) {
      res.writeHead(302, {
        Location:
          "https://oppp.online/api/card-thumb/" +
          front[1].toLowerCase() +
          ".png",
      });
      return res.end();
    }
    if (
      !file.startsWith(pub + sep) ||
      !existsSync(file) ||
      !statSync(file).isFile()
    )
      fail(404, "File not found.");
    res.setHeader(
      "Content-Type",
      mime[extname(file)] || "application/octet-stream",
    );
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
  } catch (e) {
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
