import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createCatalogMatch, createCatalogRulesFixture, hydrate} from "../catalog-game.mjs";

// Homogeneous fixture decks put the subject in the required zone for each
// check. The match API separately tests deck construction with real lists.
const deck = id => ({leader: "ST01-001", cards: {[id]: 50}});
test("direct simulation enforces copy count, Leader color and Leader-specific deck rules", () => {
  const cards = JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
  const allowed = {leader:"OP01-060",cards:{"OP01-075":50}};
  assert.ok(createCatalogMatch(allowed,allowed,"unlimited-copies").observe());
  assert.throws(()=>createCatalogMatch(deck("OP01-012"),allowed,"copies"),/copy limit/);
  assert.throws(()=>createCatalogMatch({...allowed,leader:"ST01-001"},allowed,"color"),/ineligible/);
  const restricted = Object.values(cards).find(c => c.kind === "CHARACTER" && c.color==="Red" && c.cost>=5);
  const east = Object.values(cards).filter(c => c.kind==="CHARACTER" && c.color==="Red" && c.cost<5).slice(0,13);
  const main = Object.fromEntries(east.map((c,i)=>[c.id,i===12?1:4]));
  main[restricted.id]=1;
  assert.throws(()=>createCatalogMatch({leader:"OP12-001",cards:main},allowed,"leader-cost"),/ineligible/);
});
test("reviewed discrepancies stop real games and leave preexisting saves inspectable", () => {
  const reviews = JSON.parse(readFileSync(new URL("../data/effect-reviews.json",import.meta.url)));
  const catalog = JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
  for (const [id,review] of Object.entries(reviews)) {
    if (!Object.keys(review.gaps ?? {}).length) continue;
    const affected = catalog[id].kind === "LEADER" ? {...deck("OP01-012"),leader:id} : deck(id);
    assert.throws(()=>createCatalogMatch(deck("OP01-012"),affected,"guard"),new RegExp(id));
    const fixture = createCatalogRulesFixture(deck("OP01-012"),affected,"guard");
    const saved = hydrate(fixture.snapshot());
    const view = saved.observe(true);
    assert.ok(view.rulesHold.includes(id));
    assert.deepEqual(view.legalActions,[]);
    assert.throws(()=>saved.bot(),new RegExp(id));
    assert.throws(()=>saved.command(view.revision,{type:"ADVANCE_PHASE"}),new RegExp(id));
    assert.equal(saved.observe().revision,view.revision);
  }
});
test("an unresolved review blocks a deck through direct commands and bot calls until the finding clears", () => {
  // Load a temporary review in an isolated process, without changing the game's real catalog.
  execFileSync(process.execPath, ["--input-type=module","-e",`
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    import assert from "node:assert/strict";
    const read = fs.readFileSync;
    fs.readFileSync = function(path,...args) {
      if (path instanceof URL && path.pathname.endsWith("/data/effect-reviews.json"))
        return JSON.stringify({"OP01-075":{gaps:{"effect/0":"Synthetic test finding"}}});
      return read.call(this,path,...args);
    };
    syncBuiltinESMExports();
    const {createCatalogMatch,createCatalogRulesFixture,hydrate} = await import("./catalog-game.mjs");
    const deck = {leader:"OP01-060",cards:{"OP01-075":50}};
    assert.throws(()=>createCatalogMatch(deck,deck,"known-issue"),/Synthetic test finding/);
    const match = hydrate(createCatalogRulesFixture(deck,deck,"old-save").snapshot());
    const view = match.observe(true);
    assert.match(view.rulesHold,/OP01-075/);
    assert.equal(view.legalActions.length,0);
    assert.throws(()=>match.bot(),/Synthetic test finding/);
    assert.throws(()=>match.command(view.revision,{type:"ADVANCE_PHASE"}),/Synthetic test finding/);
    assert.equal(match.observe().revision,view.revision);
    match.command(view.revision,{type:"CONCEDE"});
    assert.ok(match.observe().winner);
  `], {cwd:fileURLToPath(new URL("..",import.meta.url))});
});
function choose(match, predicate) {
  const view = match.observe(true);
  const action = view.legalActions.find(({command}) => predicate(command));
  assert.ok(action, "Expected an offered action during " + view.phase);
  match.act(view.revision, action.actionId);
}
const keep = match => choose(match, cmd => cmd.choiceId === "KEEP");
const end = match => choose(match, cmd => cmd.type === "ADVANCE_PHASE");
const pass = match => choose(match, cmd => cmd.type === "PASS");
function open(a,b,first="p1") {
  const m = createCatalogRulesFixture(deck(a),deck(b),"public-state/"+a+"/"+b,first);
  keep(m);
  keep(m);
  return m;
}
test("the opening chooser, first seat, turn owner and battle responder stay distinct after resuming", () => {
  const m = createCatalogRulesFixture(deck("OP01-012"),deck("ST01-006"),"priority","coin",4,false,"p1");
  const before = m.observe(true);
  assert.equal(before.firstPlayer,null);
  assert.equal(before.turnSequence,0);
  assert.equal(before.activePlayer,"p1");
  assert.equal(before.self.hand.length,0);
  choose(m,cmd => cmd.choiceId==="SECOND");
  assert.equal(m.observe(true).firstPlayer,"p2");
  assert.equal(m.observe(true).activePlayer,"p2");
  keep(m);
  assert.equal(m.observe(true).activePlayer,"p1");
  keep(m);
  end(m);
  end(m);
  choose(m,cmd=>cmd.type==="DECLARE_ATTACK");
  const resumed = hydrate(structuredClone(m.snapshot())).observe(true);
  assert.deepEqual(resumed,m.observe(true));
  assert.equal(resumed.firstPlayer,"p2");
  assert.equal(resumed.turnPlayer,"p2");
  assert.equal(resumed.turnSequence,3);
  assert.equal(resumed.self.seat,"p1");
  assert.equal(resumed.activePlayer,"p1");
  assert.equal(resumed.battle.attackerInstanceId,resumed.opponent.leader.instanceId);
  assert.equal(resumed.battle.targetInstanceId,resumed.self.leader.instanceId);
  assert.equal(resumed.opponent.hand,undefined);
});

test("a Character played by a Life Trigger can attack on its controller's following turn, whichever seat started", () => {
  for (const first of ["p1","p2"]) {
    const m = open("OP01-037","OP01-037",first);
    end(m);
    end(m);
    choose(m,cmd=>cmd.type==="DECLARE_ATTACK");
    while (m.observe().battleStep && !m.observe().prompt) pass(m);
    choose(m,cmd=>cmd.type==="REVEAL_TRIGGER" && cmd.reveal);
    const entered = m.observe(true).opponent.board[0];
    assert.ok(entered.enteredThisTurn);
    const previousRound = m.observe().turn;
    end(m);
    const v = m.observe(true);
    assert.equal(v.turn,previousRound);
    assert.ok(!v.self.board[0].enteredThisTurn);
    const attack = v.legalActions.find(a=>a.command.attackerInstanceId===entered.instanceId);
    assert.ok(attack);
    const legacy = structuredClone(m.snapshot());
    delete legacy.seatTurnMarkers;
    legacy.state.players.find(p=>p.characters[0]).characters[0].turnPlayed = previousRound;
    const resumed = hydrate(legacy);
    assert.deepEqual(resumed.observe(true).legalActions,v.legalActions);
    resumed.command(v.revision,attack.command);
    assert.equal(resumed.observe().battle.attackerInstanceId,entered.instanceId);
  }
});

test("Zoro's aura appears on each affected Character only while the actual power bonus applies", () => {
  const d = {leader:"OP01-001",cards:{"ST01-006":50}};
  const start = createCatalogRulesFixture(d,d,"zoro-state");
  keep(start);
  keep(start);
  const s = start.snapshot();
  s.state.players[0].donCostArea.push(...s.state.players[0].donDeck.splice(0,1));
  const m = hydrate(s);
  choose(m,cmd=>cmd.type==="PLAY_CARD");
  const before = m.observe(true);
  assert.deepEqual(before.self.board[0].effectiveKeywords,["BLOCKER"]);
  assert.deepEqual(before.self.board[0].statuses,[]);
  m.command(before.revision,{type:"ATTACH_DON",count:1,targetInstanceId:before.self.leader.instanceId});
  const active = m.observe(true).self.board[0];
  assert.equal(active.power,active.printedPower+1000);
  assert.ok(active.statuses.some(s=>s.source==="Roronoa Zoro" && s.effects.includes("MODIFY_POWER 1000")));
  end(m);
  const defending = m.observe(true).opponent.board[0];
  assert.equal(defending.power,defending.printedPower);
  assert.deepEqual(defending.statuses,[]);
});
