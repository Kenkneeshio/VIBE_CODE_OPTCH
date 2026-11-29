import {readFileSync,writeFileSync} from "node:fs";
import {gzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const series=process.argv[2] || "random-rematch-10";
assert.match(series,/^[a-z0-9-]+$/);
const output="data/training/"+series,cache=".cache/"+series;
const read=path=>JSON.parse(readFileSync(path));
const schedule=read(output+"/schedule.json");
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const summary=[],decisions=[];
for(const [i,setup] of schedule.games.entries()){
  const list=schedule.decks[i],deck=catalogDeck(readDeck(list.text,cards,prints,ids));
  const match=createCatalogMatch(deck,deck,setup.seed,"coin",schedule.optionsVersion ?? 1);
  const side=seat=>seat===setup.astraSeat?"Astra AI":"OPAI";
  let first,astraChoices=0;
  for(const line of readFileSync(cache+"/"+i+".jsonl","utf8").trim().split("\n")){
    const row=JSON.parse(line),v=match.observe();
    assert.equal(row.seat,v.activePlayer);
    assert.equal(row.revision,v.revision);
    assert.equal(row.version,schedule.version);
    if(schedule.decisionNotes){
      for(const key of ["reason","shortTerm","longTerm"])assert.ok(typeof row[key]==="string" && row[key].trim(),key+" missing at "+i+"/"+v.revision);
    }
    if(!first && !match.snapshot().state.pregame)first=side(v.turnPlayer);
    if(row.source===schedule.model){
      assert.deepEqual(JSON.parse(JSON.stringify(v)),row.view);
      assert.deepEqual(JSON.parse(JSON.stringify(v.legalActions[row.index].command)),row.command);
      assert.ok(row.reason.trim());astraChoices++;
    }
    decisions.push({match:i+1,...row});
    match.command(v.revision,row.command);
  }
  const v=match.observe();
  if(!process.argv.includes("--partial"))assert.ok(v.winner);
  const winner=v.activePlayer===v.winner?v.self:v.opponent;
  summary.push({match:i+1,deck:list.name,first,winner:v.winner?side(v.winner):null,winnerLife:v.winner?winner.lifeCount:null,turn:v.turn,actions:v.revision,astraChoices});
}
writeFileSync(output+"/decisions.jsonl.gz",gzipSync(decisions.map(r=>JSON.stringify(r)).join("\n")+"\n"));
writeFileSync(output+"/results.json",JSON.stringify({version:schedule.version,model:schedule.model,reasoning:schedule.reasoning,games:summary},null,2)+"\n");
console.table(summary);
