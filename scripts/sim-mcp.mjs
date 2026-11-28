import { createInterface } from "node:readline";
import { game, decks, audit } from "./sim-engine.mjs";
import { readFileSync } from "node:fs";
import { tuned } from "../public/preload-engine.mjs";
const statistics = JSON.parse(
  readFileSync(new URL("../public/tuning.json", import.meta.url)),
);
const string = { type: "string" },
  integer = { type: "integer" };
const definitions = [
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
let match,
  errors = [];
async function call(name, p) {
  if (name === "audit") return audit();
  if (name === "statistics") return statistics;
  if (name === "start" || name === "start_variant") {
    if (!decks[p.p1] || !decks[p.p2] || typeof p.seed !== "string")
      throw Error("Supply two preload leader IDs and a seed");
    if (name === "start_variant" && !statistics[p.p1]?.promising)
      throw Error("No promoted variant for this leader");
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
    return match.observe();
  }
  if (!match) throw Error("Start a match first");
  if (name === "observe") return match.observe();
  if (name === "trace") return { moves: match.trace, errors };
  if (name === "act") return match.act(p.revision, p.actionId);
  if (name === "step")
    return match.observe().phase === "finished" ? match.observe() : match.bot();
  if (name === "finish") {
    while (match.observe().phase !== "finished" && match.trace.length < 1500)
      await match.bot();
    if (!match.observe().winner) throw Error("Action limit reached");
    return {
      winner: match.observe().winner,
      turn: match.observe().turn,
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
            properties,
            required: Object.keys(properties),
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
