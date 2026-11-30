import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {judgeContinuation} from "../opai-strength-rubric.mjs";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
test("whole-match judge uses relative scores and leaves the real board untouched",()=>{
 const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),s=read("data/training/roger-adaptive-01/schedule.json");
 const deck=catalogDeck(readDeck(s.decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
 const m=createCatalogMatch(deck,deck,"rubric-symmetry","p1",3,true),snap=structuredClone(m.snapshot()),policy=read("data/local-action-policy.json");
 const check=actor=>judgeContinuation(hydrate(structuredClone(snap)),actor,cards,policy);
 const a=check(0),b=check(1);
 assert.ok(Math.abs(a.value+b.value-100)<1e-8);
 assert.ok(a.dims.every((x,i)=>x>=0 && x<=1 && Math.abs(x+b.dims[i]-1)<1e-8));
 assert.deepEqual(m.snapshot(),snap);
});
