import { createHash } from 'node:crypto';
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCatalogMatch, catalogDeck } from "../catalog-game.mjs";
import { readDeck } from "../deck-box.mjs";
const load = path => JSON.parse(readFileSync(new URL("../"+path, import.meta.url)));
test("AI advances after two sources successively decline optional DON!!", () => {
  const cards=load("data/cards.json"), prints=load("data/oppp-print-codes.json"), ids=new Set(Object.keys(cards));
  const lists=[load("public/preloaded-decks.json").find(p=>p.leader==="OP17-039"),
    load("public/archive-decks.json").find(p=>p.leader==="ST12-001")];
  const [a,b]=lists.map(p=>catalogDeck(readDeck(p.text,cards,prints,ids)));
  const m=createCatalogMatch(a,b,"round-robin/7/23","p1");
  let o=m.observe();
  for(let n=0;n<1000 && !o.winner;n++) o=m.bot();
  assert.ok(o.winner);
});
test("Boa Hancock vs. Zoro & Sanji completes the three-point table", () => {
  const cards = load("data/cards.json");
  const prints = load("data/oppp-print-codes.json");
  const lists = [
    load("public/preloaded-decks.json").find(p => p.leader === "OP14-041"),
    load("public/archive-decks.json").find(p => p.leader === "ST12-001"),
  ];
  const decks = lists.map(p => catalogDeck(readDeck(p.text, cards, prints, new Set(Object.keys(cards)))));
  const seed = "team-robin/481/2";
  const toss = createHash("sha256").update(seed).digest()[1];
  const match = createCatalogMatch(...decks, seed + "/table/2", toss % 2 ? "p2" : "p1");
  let state = match.observe();
  for (let n = 0; n < 1000 && !state.winner; n++) state = match.bot();
  assert.ok(state.winner);
});
