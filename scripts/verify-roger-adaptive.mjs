import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=file=>JSON.parse(readFileSync(file)),archive=v=>JSON.parse(gunzipSync(readFileSync("data/policies/"+v+".json.gz")));
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const results=[];
for(let round=1;round<=10;round++){
  const path="data/training/roger-adaptive-"+String(round).padStart(2,"0"),s=read(path+"/schedule.json"),a=read(path+"/analysis.json");
  const policy=archive(a.version),next=archive(a.nextVersion),deck=catalogDeck(readDeck(s.decks[0].text,cards,prints,new Set(Object.keys(cards))));
  const m=createCatalogMatch(deck,deck,s.games[0].seed,s.first,s.optionsVersion);
  const rows=gunzipSync(readFileSync(path+"/actions.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
  let used=0;
  for(const row of rows){
    const view=m.observe();assert.equal(row.revision,view.revision);assert.equal(row.seat,view.activePlayer);
    if(row.source==="local"){
      const b=hydrate(structuredClone(m.snapshot()));b.bot(true,policy,true);
      const entry=b.trace.at(-1);assert.deepEqual(JSON.parse(JSON.stringify(entry.command)),row.command);
      if(entry.goalId==="roger-replay-lesson")used++;
    }
    if(a.added.some(x=>x.revision===row.revision)){
      const b=hydrate(structuredClone(m.snapshot()));b.bot(true,next,true);
      const offer=view.legalActions.find(x=>JSON.stringify(x.command)===JSON.stringify(b.trace.at(-1).command));
      assert.equal(offer?.summary,view.legalActions[row.observerNote?.recommended ?? row.index].summary);
    }
    m.command(row.revision,row.command);
  }
  assert.equal(m.observe().winner===s.games[0].astraSeat?"Astra AI":"OPAI",a.winner);
  results.push({round,policy:a.version,winner:a.winner,first:a.first,turn:a.turn,life:a.final.OPAI.life+" / "+a.final.Astra.life,actions:rows.length,added:a.added.length,priorLessonsUsed:used});
}
console.table(results);
writeFileSync("data/training/roger-adaptive-results.json",JSON.stringify(results,null,2));
