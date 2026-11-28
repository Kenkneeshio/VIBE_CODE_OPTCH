import {readFileSync,writeFileSync,existsSync,mkdirSync} from "node:fs";
import {gzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const dir=".cache/astra-mirror-30", load=p=>JSON.parse(readFileSync(p)),manifest=load("scripts/astra-mirror-30.json");
const cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const deckFor=id=>catalogDeck(readDeck(manifest.decks.find(d=>d.leader===id).text,cards,prints,ids));
const decisions=[],games=[];const clean=x=>JSON.parse(JSON.stringify(x));
for(const [game,setup] of manifest.games.entries()){
 const file=dir+"/"+game+".jsonl";if(!existsSync(file))continue;
 const deck=deckFor(setup.leader),m=createCatalogMatch(deck,deck,setup.seed,"coin");
 for(const line of readFileSync(file,"utf8").trim().split("\n").filter(Boolean)){
  const r=JSON.parse(line),view=m.observe();assert.equal(view.revision,r.revision);assert.equal(view.activePlayer,r.seat);
  if(r.source===manifest.model){
    assert.equal(view.activePlayer,setup.astraSeat);
    assert.deepEqual(clean(view.legalActions[r.index].command),r.command);
    assert.deepEqual(clean(view),r.view);
  }
  decisions.push({game,...r,battle:m.snapshot().state.turn.battle});
  m.command(r.revision,r.command);
 }
 const v=m.observe();games.push({game,...setup,winner:v.winner,revision:v.revision,turn:v.turn});
}
assert.equal(games.filter(g=>g.winner).length,30,"Export after all 30 games finish");
mkdirSync("data/training",{recursive:true});
writeFileSync("data/training/astra-mirror-30.jsonl.gz",gzipSync(decisions.map(JSON.stringify).join("\n")+"\n",{level:9}));
const updates=existsSync(dir+"/validation.jsonl")?readFileSync(dir+"/validation.jsonl","utf8").trim().split("\n").map(JSON.parse):[];
const result={model:manifest.model,reasoning:manifest.reasoning,paidGames:games.length,
 astraWins:games.filter(g=>g.winner===g.astraSeat).length,localWins:games.filter(g=>g.winner!==g.astraSeat).length,
 labeledDecisions:decisions.filter(d=>d.source===manifest.model).length,updates,games};
writeFileSync("data/training/astra-mirror-results.json",JSON.stringify(result,null,2)+"\n");
console.log(result.paidGames,"finished;",result.labeledDecisions,"verified Astra choices");
