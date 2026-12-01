// Recover paid teacher labels from finished games, using the exact recorded menu revision.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {gunzipSync} from "node:zlib";
import {catalogDeck, createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {encodeDecision, encoderVersion, publicBattle} from "../neural-features.mjs";

const output = process.argv[2];
const read = path => JSON.parse(readFileSync(path));
const cards = read("data/cards.json"), prints = read("data/oppp-print-codes.json");
const rows = [], sources = [], groups = new Set();
for (const name of readdirSync("data/training").filter(s => /^roger-adaptive-\d+$/.test(s)).sort()) {
  const dir = join("data/training", name);
  const schedule = read(join(dir, "schedule.json"));
  const archive = readFileSync(join(dir, "actions.jsonl.gz"));
  const game = schedule.games[0];
  assert.equal(schedule.games.length, 1);
  assert.equal(game.leader, "OP13-003");
  assert(!groups.has(game.seed));
  groups.add(game.seed);
  const deck = catalogDeck(readDeck(schedule.decks[0].text,cards,prints,new Set(Object.keys(cards))));
  const match = createCatalogMatch(deck, deck, game.seed, schedule.first, schedule.optionsVersion);
  let count = 0;
  for (const row of gunzipSync(archive).toString().trim().split("\n").map(JSON.parse)) {
    const view = match.observe();
    assert.equal(row.revision, view.revision);
    assert.equal(row.seat, view.activePlayer);
    if (row.source === schedule.model && view.legalActions.length > 1) {
      assert.equal(row.seat, game.astraSeat);
      const choice = view.legalActions.findIndex(a => JSON.stringify(a.command) === JSON.stringify(row.command));
      assert(choice >= 0, "Teacher choice missing from original menu");
      rows.push({group:game.seed, revision:row.revision, choice, features:encodeDecision(view, publicBattle(match), encoderVersion)});
      count++;
    }
    match.command(view.revision, row.command);
  }
  const winner = match.observe().winner;
  assert(["p1","p2"].includes(winner));
  assert.equal(winner === game.astraSeat ? "Astra AI" : "OPAI", read(join(dir,"analysis.json")).winner);
  sources.push({group:game.seed, teacher:schedule.model, decisions:count, archive:name,
    sha256:createHash("sha256").update(archive).digest("hex")});
}
assert(groups.size >= 4 && rows.length > 0);
const cache = "runtime/training/coach-cache";
if (existsSync(cache)) {
  for (const name of readdirSync(cache).filter(s => s.endsWith(".json")).sort()) {
    const raw = readFileSync(join(cache,name));
    const r = JSON.parse(raw);
    assert.equal(r.encoderVersion,encoderVersion);
    assert.equal(r.teacher,"gpt-6.2-astra");
    assert.equal(r.effort,"low");
    assert.equal(name,createHash("sha256").update(JSON.stringify([r.key,r.teacher,r.effort])).digest("hex")+".json");
    assert(Number.isInteger(r.choice) && r.features[r.choice]);
    rows.push({group:r.group,revision:r.revision,choice:r.choice,features:r.features});
    groups.add(r.group);
    sources.push({group:r.group,teacher:r.teacher,decisions:1,review:r.key,sha256:createHash("sha256").update(raw).digest("hex")});
  }
}
mkdirSync(dirname(output), {recursive:true});
// Off-policy demonstrations stay separate from PPO's known behavior probabilities.
// Only validated catalog Roger mirrors can contribute to this specific action encoder.
const live=join(process.env.GAME_DATA_DIR||"runtime","training","live-games","matches");
if(existsSync(live)){
  const historicalDeals=new Set([...groups].map(g=>createHash("sha256").update("deal/"+g).digest("hex")));
  const rank=s=>createHash("sha256").update(output+"/"+s).digest("hex");
  let added=0;
  for(const file of readdirSync(live).filter(s=>s.endsWith(".json.gz")).sort((a,b)=>rank(a).localeCompare(rank(b)))){
    const capture=JSON.parse(gunzipSync(readFileSync(join(live,file))));
    if(capture.format!=="catalog-1v1"||!capture.expert?.length)continue;
    const group="live/"+capture.group;
    if(groups.has(group)||historicalDeals.has(capture.group))continue;
    const examples=[...capture.expert].sort((a,b)=>rank(file+"/"+a.revision).localeCompare(rank(file+"/"+b.revision))).slice(0,32);
    for(const e of examples)rows.push({group,revision:e.revision,choice:e.choice,features:e.features});
    groups.add(group);
    sources.push({group,source:capture.source,decisions:examples.length,capture:capture.id,
      controllers:[...new Set(examples.map(e=>e.controller))]});
    if(++added>=8)break;
  }
}
writeFileSync(output, JSON.stringify({encoderVersion,sources,rows}), {flag:"wx"});
console.log(JSON.stringify({games:groups.size,decisions:rows.length}));
