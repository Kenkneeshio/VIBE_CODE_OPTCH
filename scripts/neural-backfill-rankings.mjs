import assert from "node:assert/strict";
import {readFileSync, writeFileSync, renameSync} from "node:fs";
import {createInterface} from "node:readline";
import {createCatalogMatch} from "../catalog-game.mjs";
import {recordGameUse, emptyRanks, useTypes} from "./neural-rankings.mjs";

const [bookFile, round] = process.argv.slice(2);
const book = JSON.parse(readFileSync(bookFile)).decks;
const meta = JSON.parse(readFileSync(round+"/games.jsonl.meta.json"));
const totals = emptyRanks(), seen = new Set();
for await (const line of createInterface({input:process.stdin, crlfDelay:Infinity})) {
  const replay = JSON.parse(line), game = Number(replay.group.split("/").at(-1));
  assert.equal(replay.group,meta.seed+"/"+game);
  assert(!seen.has(game)); seen.add(game);
  const decks = meta.deckSchedule[game].map(i=>book[i]);
  assert.deepEqual(replay.decks,decks.map(d=>d.id));
  const match = createCatalogMatch(...decks,replay.group,replay.first,meta.menuRevision,false,replay.opening?.winner);
  const usage = recordGameUse();
  for (const [rev,{seat,action}] of replay.actions.entries()) {
    if (useTypes.has(action.type)) {
      const {state} = match.snapshot();
      const hand = state.players[seat==="p1"?0:1].hand;
      usage.action(seat,state.turn.number,action.type,hand.find(c=>c.instanceId===action.cardInstanceId)?.cardId);
    }
    match.command(rev,action);
  }
  assert.equal(match.observe().winner,replay.winner);
  usage.finish(totals,decks.map(d=>d.leader),replay.winner);
}
assert.equal(seen.size,meta.games);
const file = round+"/games.jsonl.rankings.json";
writeFileSync(file+".tmp",JSON.stringify(totals));renameSync(file+".tmp",file);
