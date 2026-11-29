import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const report={actions:0,games:0,rejections:0,promptTypes:{},completed:0,legacyCounterRedirects:0};
const files=[["scripts/astra-mirror-30.json","data/training/astra-mirror-30.jsonl.gz"],
 ...["random-rematch-10","opai-astra-10-v2"].map(s=>["data/training/"+s+"/schedule.json","data/training/"+s+"/decisions.jsonl.gz"])];
for(const [manifest,file] of files){
 const s=read(manifest),rows=gunzipSync(readFileSync(file)).toString().trim().split("\n").map(JSON.parse);
 for(const [i,setup] of s.games.entries()){
  const deck=catalogDeck(readDeck(s.decks.find(d=>d.leader===setup.leader).text,cards,prints,ids)),m=createCatalogMatch(deck,deck,setup.seed,"coin");
  for(const r of rows.filter(x=>(x.game??x.match-1)===i)){
   const v=m.observe(),invalid=[];
   if(v.prompt){
    report.promptTypes[v.prompt.promptType]=(report.promptTypes[v.prompt.promptType]||0)+1;
    if(r.command.type==="SELECT_TARGET")invalid.push({...r.command,selectedInstanceIds:["unavailable-target"]});
    if(r.command.type==="ARRANGE_TOP_CARDS")invalid.push({...r.command,orderedInstanceIds:["unknown-card"]});
   }
   if(r.command.type==="ATTACH_DON")invalid.push({...r.command,count:v.self.activeDon+1});
   for(const cmd of invalid){
     const before=JSON.stringify(m.snapshot());
     assert.throws(()=>m.command(r.revision,cmd));
     assert.equal(JSON.stringify(m.snapshot()),before);
     report.rejections++;
   }
   // These archives predate recipient-aware symbol Counters. Replay the actual
   // historical power change so later recorded choices see their original board.
   let replayCommand=r.command;
   if(replayCommand.type==="USE_COUNTER"){
     const historicalTarget=m.snapshot().state.turn.battle.targetInstanceId;
     if(replayCommand.counterTargetInstanceId!==historicalTarget){
       replayCommand={...replayCommand,counterTargetInstanceId:historicalTarget};
       report.legacyCounterRedirects++;
     }
   }
   try{m.command(r.revision,replayCommand);}catch(e){throw Error(manifest+" game "+i+" revision "+r.revision+": "+e.message);}
   report.actions++;
  }
  report.games++;report.completed+=Number(!!m.observe().winner);
 }
}
writeFileSync("data/training/opai-player-rules-audit.json",JSON.stringify(report,null,2)+"\n");console.log(report);
