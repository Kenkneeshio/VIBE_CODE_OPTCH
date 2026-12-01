import { lobbyFor, briefing, accept, waiting, lobbyView } from "../match-lobby.mjs";
import { createCatalogMatch, coverage, catalogDeck } from "../catalog-game.mjs";
import { createTeamMatch,createStoreMatch } from "../team-match.mjs";
import { createInterface } from "node:readline";
import { game, decks, audit } from "./sim-engine.mjs";
import { randomUUID } from "node:crypto";
import {join} from "node:path";
import { readFileSync, mkdirSync, appendFileSync } from "node:fs";
import { tuned } from "../public/preload-engine.mjs";
const statistics = JSON.parse(
  readFileSync(new URL("../public/tuning.json", import.meta.url)),
);
const string = { type: "string" },
  integer = { type: "integer" };
const definitions = [
  ["briefing","Read all deck lists, matchup card data, research instructions and your saved plan",{seat:string}],
  ["ready","Accept ready for your seat after researching. Supply your strategy and source URLs as plan.",{seat:string,plan:string}],
  [
    "start_team",
    "Start a shared Buddy Battle with compatible OPPP lists for A1, B1, A2 and B2. Use ruleset store for Store 2-on-2.",
    {
      a1: string,
      b1: string,
      a2: string,
      b2: string,
      round: integer,
      ruleset:{type:"string",enum:["buddy","store"]},
      seed: string,
    },
  ],
  [
    "start_catalog",
    "Start a full-catalog game with two OPPP lists",
    { one: string, two: string, seed: string },
  ],
  [
    "catalog_command",
    "Submit a detailed prompt reply or engine command",
    { revision: integer, command: { type: "object" } },
  ],
  ["audit", "Catalog and preload identity coverage", {}],
  [
    "start",
    "Start a seeded preload match",
    { p1: string, p2: string, seed: string },
  ],
  [
    "statistics",
    "Per-deck paired simulation results and experimental changes",
    {},
  ],
  [
    "start_variant",
    "Start a seeded match with the tested player-one variant",
    { p1: string, p2: string, seed: string },
  ],
  ["observe", "Read the active seat and legal moves", {}],
  ["act", "Submit one offered move", { revision: integer, actionId: string }],
  ["step", "Let the rules AI choose one action", {}],
  ["finish", "Run remaining AI decisions to a winner", {}],
  ["trace", "Read the sequence of decisions and debug errors", {}],
];
let match, lobby,
  errors = [];
let recording;
function archive(event){
  appendFileSync(recording,JSON.stringify({at:Date.now(),...event})+"\n");
}
function openRecording(name,p){
  const dir=join(process.env.GAME_DATA_DIR || "runtime","mcp-recordings");
  mkdirSync(dir,{recursive:true});
  recording=join(dir,randomUUID()+".jsonl");
  archive({type:"start",seat:"host",controller:"mcp-client",name,setup:p,initial:match.snapshot?.() ?? match.observe()});
}
async function tracked(run,p,local=false){
  const before=match.observe();
  const controller=local?"local-ai":p.controller || "mcp-client";
  if(controller==="gpt-6.2-astra" && !p.reason?.trim())throw Error("Supply a short tactical reason.");
  const result=await run();
  archive({type:"move",controller,seat:before.activePlayer,revision:before.revision,entry:match.trace.at(-1),
    ...(controller==="gpt-6.2-astra"?{reasoning:"low",reason:p.reason}:{}),winner:match.observe().winner});
  return result;
}
async function call(name, p) {
  if (name === "audit") {
    const result = audit(),
      missing = result.missingCatalog;
    const checked = coverage(missing);
    return {
      ...result,
      preloadEngineMissing: missing,
      missingCatalog: checked.filter((c) => c.errors.length).map((c) => c.id),
      catalogExpansion: checked.length,
      buddyDecks:JSON.parse(readFileSync(new URL("../public/buddy-decks.json",import.meta.url))),
    };
  }
  if (name === "start_catalog" || name === "start_team") {
    if(name==="start_team" && p.ruleset!==undefined && !["buddy","store"].includes(p.ruleset))throw Error("Unknown team ruleset.");
    const { readDeck } = await import("../deck-box.mjs");
    const catalog = JSON.parse(
      readFileSync(new URL("../data/cards.json", import.meta.url)),
    );
    const prints = JSON.parse(
      readFileSync(new URL("../data/oppp-print-codes.json", import.meta.url)),
    );
    const toDeck = (text) =>
      catalogDeck(
        readDeck(text, catalog, prints, new Set(Object.keys(catalog))),
      );
    lobby=lobbyFor((name==="start_team"?[p.a1,p.b1,p.a2,p.b2]:[p.one,p.two]).map(toDeck));
    match =
      name === "start_team"
        ? (p.ruleset==="store"?createStoreMatch:createTeamMatch)(
            ...[p.a1, p.b1, p.a2, p.b2].map(toDeck),
            p.seed,
            p.round, true,
          )
        : createCatalogMatch(toDeck(p.one), toDeck(p.two), p.seed, "coin");
    errors = [];
    if(name==="start_team")lobby.ruleset=p.ruleset??"buddy";
    openRecording(name,p);
    return {...lobbyView(lobby,match.observe().revision), briefing:briefing(lobby,lobby.seats[0])};
  }
  if (name === "catalog_command") {
    if (!match?.command) throw Error("Start a catalog match first");
    if(waiting(lobby)) throw Error("Waiting for all seats and the countdown.");
    await tracked(()=>match.command(p.revision,p.command),p);
    return match.observe();
  }
  if (name === "statistics") return statistics;
  if (name === "start" || name === "start_variant") {
    if (!decks[p.p1] || !decks[p.p2] || typeof p.seed !== "string")
      throw Error("Supply two preload leader IDs and a seed");
    if (name === "start_variant" && !statistics[p.p1]?.promising)
      throw Error("No promoted variant for this leader");
    lobby=lobbyFor([name==="start_variant"?tuned(decks[p.p1],statistics[p.p1]):decks[p.p1],decks[p.p2]]);
    match = game(
      name === "start_variant"
        ? tuned(decks[p.p1], statistics[p.p1])
        : decks[p.p1],
      decks[p.p2],
      p.seed,
      "p1",
      false,
      ["p1", "p2"],
    );
    errors = [];
    openRecording(name,{...p,lists:[(name==="start_variant"?tuned(decks[p.p1],statistics[p.p1]):decks[p.p1]).cards,decks[p.p2].cards]});
    return {...lobbyView(lobby,match.observe().revision), briefing:briefing(lobby,lobby.seats[0])};
  }
  if (!match) throw Error("Start a match first");
  if(name==="briefing") return briefing(lobby,p.seat);
  if(name==="ready" && !lobby.ready.includes(p.seat)){accept(lobby,p.seat,p.plan);archive({type:"ready",seat:p.seat,controller:p.controller || "mcp-client"}); }
  if(waiting(lobby)) {
    if(name==="observe"||name==="ready") return lobbyView(lobby,match.observe().revision);
    throw Error("Waiting for all seats and the countdown.");
  }
  if (name === "observe" || name==="ready") {
    const view=match.observe();
    return {...view, strategy:lobby.plans[view.activePlayer]};
  }
  if (name === "trace") return { moves: match.trace, errors };
  if (name === "act") return tracked(()=>match.act(p.revision,p.actionId),p);
  if (name === "step")
    return match.observe().phase === "finished" ? match.observe() : tracked(()=>match.bot(),p,true);
  if (name === "finish") {
    let remaining = match.observe().format === "2v2" ? 3000 : 1500;
    let final = match.observe();
    while (final.phase !== "finished" && remaining-- > 0)
      final = await tracked(()=>match.bot(),p,true);
    if (!match.observe().winner) throw Error("Action limit reached");
    return {
      winner: final.winner,
      turn: final.turn,
      ...(final.tables ? { score: final.score, tables: final.tables } : {}),
      actions: match.trace.length,
    };
  }
  throw Error("Unknown tool");
}
for await (const line of createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})) {
  let id = null;
  try {
    const msg = JSON.parse(line);
    id = msg.id;
    if (id === undefined) continue;
    let result;
    if (msg.method === "initialize")
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "op-sim-game", version: "1.0.0" },
      };
    else if (msg.method === "ping") result = {};
    else if (msg.method === "tools/list")
      result = {
        tools: definitions.map(([name, description, properties]) => ({
          name,
          description,
          inputSchema: {
            type: "object",
            properties: ["act","catalog_command","ready"].includes(name)?{...properties,controller:string,reason:string}:properties,
            required: Object.keys(properties).filter(key=>name!=="start_team"||!["ruleset","round"].includes(key)),
          },
        })),
      };
    else if (msg.method === "tools/call") {
      try {
        const value = await call(msg.params.name, msg.params.arguments || {});
        result = { content: [{ type: "text", text: JSON.stringify(value) }] };
      } catch (e) {
        errors.push({ tool: msg.params.name, message: e.message });
        result = {
          isError: true,
          content: [{ type: "text", text: e.message }],
        };
      }
    } else {
      console.log(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Unknown method" },
        }),
      );
      continue;
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  } catch (e) {
    console.log(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: e.message },
      }),
    );
  }
}
