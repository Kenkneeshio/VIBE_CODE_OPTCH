import test from "node:test";
import assert from "node:assert/strict";
import {searchChoices,positionValue} from "../opai-search.mjs";
test("search expands distinct root options and picks a terminal win over material",()=>{
 const moves=["pass","attack","play","play"].map(type=>[{type},type]),visited=[];
 const result=searchChoices(moves,c=>{visited.push(c.type);return c.type},b=>b==="play"?20:0,b=>b==="attack"?10000:5);
 assert.equal(result.option[1],"attack");assert.equal(result.expanded,3);
 assert.deepEqual(visited,["pass","attack","play"]);
 assert.equal(positionValue({winner:0},0),10000);assert.equal(positionValue({winner:0},1),-10000);
});
test("search retains baseline on ties and skips rejected commands",()=>{
 const moves=["illegal","pass","play"].map(type=>[{type},type]);
 const r=searchChoices(moves,c=>c.type==="illegal"?undefined:c.type,()=>0,()=>3);
 assert.equal(r.option[1],"pass");assert.equal(r.expanded,2);
});
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {createCatalogRulesFixture as createCatalogMatch,catalogDeck,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
test("Roger searches on the live engine, preserves a checkpoint and respects each visibility switch",()=>{
 const load=p=>JSON.parse(readFileSync(p)),s=load("data/training/roger-astra-three/schedule.json"),cards=load("data/cards.json");
 const deck=catalogDeck(readDeck(s.decks[0].text,cards,load("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
 const match=createCatalogMatch(deck,deck,s.games[0].seed,s.first,s.optionsVersion);
 const rows=JSON.parse(gunzipSync(readFileSync("data/training/roger-astra-three/game-1.json.gz"))).actions;
 for(const row of rows.slice(0,37))match.command(row.revision,row.command);
 const original=structuredClone(match.snapshot()),policy={...load("data/local-action-policy.json"),legalMoveSearch:true};
 for(const visibility of [[true,true,true],[false,true,true],[true,false,true],[true,true,false]]){
   const branch=hydrate(structuredClone(original));branch.bot(true,policy,true,...visibility);
   const search=branch.trace.at(-1).search;
   if(visibility.every(Boolean))assert.ok(search.expanded>=match.observe().legalActions.length && search.continued<=4);
   else assert.equal(search,undefined);
 }
 assert.deepEqual(match.snapshot(),original);
});
import {searchBudget} from "../opai-search.mjs";
test("difficulty 0 through 10 increases search depth and never decreases breadth",()=>{
  const budgets=Array.from({length:11},(_,level)=>searchBudget(level));
  assert.deepEqual(budgets[0],{level:0,width:0,depth:0});
  assert.deepEqual(budgets[5],{level:5,width:3,depth:10});
  assert.deepEqual(budgets[10],{level:10,width:5,depth:20});
  for(let n=1;n<11;n++){assert.ok(budgets[n].depth>budgets[n-1].depth);assert.ok(budgets[n].width>=budgets[n-1].width);}
  for(const bad of [-1,11,1.5,"5",null])assert.throws(()=>searchBudget(bad));
});
test("combined search retains the legacy strategy's verified Nami deck-out win at every enabled budget",()=>{
  const d={leader:"OP03-040",cards:{"OP03-056":50}},m=createCatalogMatch(d,d,"deck-out-proof");
  m.bot();m.bot();const s=m.snapshot(),player=s.state.players[0];
  player.deck.splice(2);player.donCostArea.push(...player.donDeck.splice(0,3));
  const policy={...JSON.parse(readFileSync("data/local-action-policy.json")),legalMoveSearch:true,strategySearch:true};
  for(const level of [1,5,10]){
    const b=hydrate(structuredClone(s));b.bot(true,policy,true,true,true,true,level);
    assert.equal(b.observe().winner,"p1");assert.equal(b.trace.at(-1).goalId,"verified-draw-win");
  }
});
