import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createCatalogMatch } from "../catalog-game.mjs";
import { createBuddyMatch } from "../buddy-match.mjs";
import { lobbyFor, lobbyView, submitThrow } from "../match-lobby.mjs";
import * as presentation from "../public/benchmark-tables/move-assets/move-cues.mjs";
import { SOUND_FAMILIES } from "../public/benchmark-tables/move-assets/move-sound.mjs";
import { visualFamilies } from "../public/benchmark-tables/move-assets/move-visuals.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const catalog = read("catalog-game.mjs");
const pin = catalog.match(/from\s+["'](\.\/\.cache\/catalog-engine-[^"']+\.mjs)["']/)[1];
const { GameActionSchema } = await import(new URL(pin, root));
const { acceptedCues, commandCue, mappedActionTypes, observationCues } = presentation;

function compareKeys(actual, expected, label) {
  assert.deepEqual([...new Set(actual)].sort(), [...new Set(expected)].sort(), label);
}

function requireCue(type, options) {
  assert.ok(mappedActionTypes.includes(type), `Missing explicit presentation for ${type}`);
  const cue = commandCue(type, options);
  assert.ok(SOUND_FAMILIES.includes(cue.family), type);
  assert.ok(visualFamilies.includes(cue.family), type);
  assert.ok(cue.label && cue.label !== "Resolve action", type);
}

test("every supported action in the live catalog schema has a sound and a visual", () => {
  const unsupported = new Set(["MANUAL_EFFECT", "UNDO"]);
  const types = GameActionSchema.options.map(option => option.shape.type.value);
  assert.ok(types.includes("PLAY_CARD"));
  compareKeys(visualFamilies, SOUND_FAMILIES, "Sound and artwork families must stay in sync");
  const decks = Object.values(JSON.parse(read("data/decks.json")));
  const game = createCatalogMatch(decks[0], decks[1], "cue-coverage");
  for (const type of types) {
    if (!unsupported.has(type)) {
      requireCue(type);
      continue;
    }
    const command = type === "MANUAL_EFFECT" ? { type, description: "Fixture" } : { type };
    assert.equal(GameActionSchema.safeParse(command).success, true);
    const revision = game.observe().revision;
    assert.throws(() => game.command(revision, command), /Unsupported simulation action/);
    assert.equal(game.observe().revision, revision);
    assert.ok(!mappedActionTypes.includes(type));
  }
});

test("event registrations match the pinned rules engine's event vocabulary", () => {
  // The pinned bundle exports the action schema but keeps its string event table private.
  const list = read(pin).match(/\bALL_GAME_EVENT_TYPES\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(list, "Locate the engine event table when upgrading the pinned engine");
  const actual = [...list[1].matchAll(/"([A-Z_]+)"/g)].map(match => match[1]);
  assert.ok(actual.includes("BATTLE_RESOLVED"));
  compareKeys(presentation.mappedEventTypes, actual, "Catalog event coverage");
  for (const type of actual) {
    const [cue] = presentation.engineEventCues([{type, playerIndex:1, payload:type==="GAME_OVER"?{winner:1}:{}}]);
    assert.ok(cue && SOUND_FAMILIES.includes(cue.family), type);
    assert.ok(visualFamilies.includes(cue.family), type);
    assert.ok(cue.label && cue.actor === "p2", type);
  }
  assert.equal(presentation.engineEventCues([{type:"GAME_OVER",playerIndex:1,payload:{winner:0}}])[0].actor,"p1");
  assert.equal(presentation.engineEventCues([{type:"GAME_OVER",playerIndex:1,payload:{winner:null}}])[0].actor,undefined);
});

test("every handler in the shipped preload runtime and practice dispatcher is registered", () => {
  // Review the actual vendor dispatch object instead of relying on one random rollout
  // to exercise rare Counter Events and Life Triggers.
  const vendor = read("public/vendor/open-optcg/runtime.mjs");
  const handlers = vendor.match(/\bACTION_HANDLERS\s*=\s*\{([^}]+)\}/);
  assert.ok(handlers);
  const preload = [...handlers[1].matchAll(/^\s*(?:"([\w-]+)"|([\w-]+)):\s*\w+/gm)]
    .map(match => match[1] || match[2]);
  assert.ok(preload.includes("activate-counter-event"));
  assert.ok(preload.includes("resolve-trigger"));
  preload.forEach(type => requireCue(type));

  const practice = read("public/engine.mjs");
  const dispatched = [
    ...practice.matchAll(/\bcase "([a-z]+)"\s*:|\ba\.type === "([a-z]+)"/g),
  ].map(match => match[1] || match[2]);
  for (const match of practice.matchAll(/\[([^\]]+)\]\.includes\(a\.type\)/g)) {
    dispatched.push(...[...match[1].matchAll(/"([a-z]+)"/g)].map(token => token[1]));
  }
  for (const essential of ["keep", "redraw", "forfeit", "attack", "resolve"]) {
    assert.ok(dispatched.includes(essential), `Find the practice handler for ${essential}`);
  }
  dispatched.forEach(type => requireCue(type));
  for (const type of ["ready", "start"]) requireCue(type);
});

test("Buddy Battle offers the real four-seat opening and produces its decision-specific cues", () => {
  const decks = JSON.parse(read("public/buddy-decks.json")).map(row => ({
    leader: row.leader,
    cards: Object.fromEntries(row.text.trim().split(/\r?\n/).slice(1).map(line => {
      const [count, id] = line.split("x");
      return [id, Number(count)];
    })),
  }));
  const game = createBuddyMatch(decks, "four-seat-cues");
  function choose(id, expected, numberOfOptions) {
    const before = game.observe();
    assert.equal(before.legalActions.length, numberOfOptions);
    const option = before.legalActions.find(row => row.command.choiceId === id);
    assert.ok(option, id);
    const after = game.command(before.revision, option.command);
    const primary = acceptedCues(option.command, before, after, before.activePlayer)[0];
    assert.equal(primary.family, expected);
    assert.equal(primary.actor, before.activePlayer);
  }
  choose("SECOND", "first", 2);
  for (const choice of ["KEEP", "REDRAW", "REDRAW", "KEEP"]) {
    choose(choice, choice === "REDRAW" ? "mulligan" : "keep", 2);
  }
  for (const row of game.observe().legalActions) requireCue(row.command.type);
  for (const [phase, choiceId, family] of [
    ["TRIGGER", "HAND", "life"], ["TRIGGER", "TRIGGER", "trigger"],
    ["ARK", "B1", "rest"], ["BOOST", "A2-L", "power"], ["OKIKU", "B2-3", "rest"],
    ["FRANKY_STAGE", "A2-31", "stage"], ["OKIKU", "NONE", "pass"],
  ]) {
    assert.equal(commandCue({type:"PLAYER_CHOICE", choiceId}, {phase}).family, family, phase);
  }
});

test("declined triggers, keep choices, card types and defensive passes use their own feedback", () => {
  for (const [command, options, family] of [
    [{type:"REVEAL_TRIGGER", reveal:true}, {}, "trigger"],
    [{type:"REVEAL_TRIGGER", reveal:false}, {}, "life"],
    [{type:"resolve-trigger", optionId:"skip"}, {}, "life"],
    [{type:"resolve-trigger", optionId:"activate"}, {}, "trigger"],
    [{type:"mulligan-decision", decision:"keep"}, {}, "keep"],
    [{type:"mulligan-decision", decision:"mulligan"}, {}, "mulligan"],
    [{type:"PLAY_CARD"}, {kind:"STAGE"}, "stage"],
    [{type:"PLAY_CARD"}, {kind:"EVENT"}, "event"],
  ]) assert.equal(commandCue(command, options).family, family, JSON.stringify(command));
  for (const phase of ["BLOCK_STEP", "COUNTER_STEP"])
    assert.match(commandCue("PASS", {phase}).label, new RegExp(phase.split("_")[0], "i"));
});

test("public state changes group repeated field cues and never carry private hand or deck details", () => {
  const secret = "unrevealed-fixture-identity";
  const player = {
    seat:"A1", leader:{instanceId:"A1-L", name:"Leader", rested:false, power:5000},
    board:[{instanceId:"A1-8", name:"Character", rested:false, power:4000}],
    hand:[{instanceId:secret, name:secret}], handCount:1, deckCount:22, lifeCount:3, donDeckCount:8, trash:[]
  };
  const before = {players:[player], phase:"MAIN"};
  const after = structuredClone(before);
  const actor = after.players[0];
  actor.leader.rested = true;
  actor.board[0].rested = true;
  actor.board[0].power += 1000;
  actor.handCount++;
  actor.deckCount--;
  const cueList = acceptedCues({type:"SELECT_TARGET", selectedInstanceIds:[secret]}, before, after, "A1");
  assert.deepEqual(cueList.map(c => c.family).sort(), ["choose","draw","power","rest"]);
  assert.equal(cueList[0].targetId, undefined);
  assert.ok(!JSON.stringify(cueList).includes(secret));
  assert.deepEqual(observationCues({...before,activeTable:1},{...after,activeTable:2}), []);

  const aim = acceptedCues({type:"DECLARE_ATTACK", attackerInstanceId:"A1-L", targetInstanceId:"A1-8"},
    before, before, "A1")[0];
  assert.equal(aim.sourceId, "A1-L");
  assert.equal(aim.targetId, "A1-8");
});

test("rule events preserve order, group only adjacent events for the same seat and strip private payloads", () => {
  const secrets = { cardId:"private-deck-top-123", cardInstanceId:"hidden-uid", name:"private-card-name" };
  const draw = playerIndex => ({type:"CARD_DRAWN", playerIndex, payload:secrets});
  const cues = presentation.engineEventCues([
    draw(1), draw(1), draw(0), {type:"CARD_KO", playerIndex:0, payload:secrets}, draw(1),
  ], ["A2","B2"]);
  assert.deepEqual(cues.map(({family,actor,repeat}) => [family,actor,repeat || 1]), [
    ["draw","B2",2], ["draw","A2",1], ["ko","A2",1], ["draw","B2",1],
  ]);
  for (const secret of Object.values(secrets)) assert.ok(!JSON.stringify(cues).includes(secret));
});

test("a sealed throw has neutral feedback, then both sounds reveal together across ties and retries", () => {
  const decks = Object.values(JSON.parse(read("data/decks.json"))).slice(0,2);
  const lobby = lobbyFor(decks, "rps");
  lobby.ready = [...lobby.seats];
  lobby.startsAt = Date.now() - 1;
  let revision = 0;
  // The view is transported as JSON; retain independent observations like a real poll.
  const view = () => structuredClone(lobbyView(lobby, revision));
  let before = view();
  function accepted(seat, hand) {
    assert.equal(submitThrow(lobby, {seat, hand, round:lobby.rps.round}), true);
    revision++;
    const after = view();
    const cues = presentation.catalogTransitions(before, after);
    assert.deepEqual(presentation.catalogTransitions(after, view()), []);
    before = after;
    return cues;
  }
  const locked = accepted("p1","scissors");
  assert.deepEqual(locked.map(c => [c.family,c.actor]), [["rps","p1"]]);
  assert.ok(!JSON.stringify(locked).includes("scissors"));
  assert.equal(before.lobby.rps.throws, undefined);
  const tied = accepted("p2","scissors");
  assert.deepEqual(tied.map(c => c.family), ["scissors","scissors","rps"]);
  assert.equal(lobby.rps.round, 2);
  assert.deepEqual(accepted("p2","rock").map(c => c.family), ["rps"]);
  const won = accepted("p1","paper");
  compareKeys(won.map(c => c.family), ["rock","paper","rps"], "revealed choices");
  assert.equal(won.at(-1).actor, "p1");
});

test("practice battle resolution sounds distinguish successful defense, Life damage and a character K.O.", () => {
  const before = {
    turn:0, phase:"counter", battle:{defender:1, from:10, to:20, counter:2000},
    players:[
      {leader:{uid:10, rested:true, power:5000}, life:4, field:[]},
      {leader:{uid:20, rested:false, power:5000}, life:3, field:[{uid:21, rested:true, power:4000}]},
    ],
  };
  const after = structuredClone(before);
  after.phase = "main";
  after.battle = null;
  const resolve = () => acceptedCues({type:"resolve"}, before, after, "p2").map(c => c.family);
  const defended = resolve();
  assert.ok(defended.length > 0);
  assert.ok(!defended.some(family => ["damage","ko","life"].includes(family)), "A defended battle did no damage");
  before.battle.counter = 0;
  after.players[1].life--;
  assert.ok(resolve().includes("life"));
  after.players[1].life++;
  before.battle.to = 21;
  after.players[1].field = [];
  assert.ok(resolve().includes("ko"));
});
