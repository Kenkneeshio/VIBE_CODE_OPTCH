import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=p=>JSON.parse(readFileSync(p));
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards)),policy=read("data/local-action-policy.json");
const stats={replayedActions:0,positionsCompared:0,changedMoves:0,examples:[]};
for(const [manifest,file] of [["scripts/astra-mirror-30.json","data/training/astra-mirror-30.jsonl.gz"],
 ...["random-rematch-10","opai-astra-10-v2"].map(s=>["data/training/"+s+"/schedule.json","data/training/"+s+"/decisions.jsonl.gz"])]){
 const s=read(manifest),rows=gunzipSync(readFileSync(file)).toString().trim().split("\n").map(JSON.parse);
 for(const [i,setup] of s.games.entries()){
  const deck=catalogDeck(readDeck(s.decks.find(d=>d.leader===setup.leader).text,cards,prints,ids));
  const m=createCatalogMatch(deck,deck,setup.seed,"coin");
  for(const r of rows.filter(x=>(x.game??x.match-1)===i)){
   const v=m.observe();
   if(v.opponent.lifeCount<=1 && v.legalActions.some(a=>a.command.type==="DECLARE_ATTACK")){
    stats.positionsCompared++;
    const commands=[false,true].map(enabled=>{
      const b=hydrate(structuredClone(m.snapshot()));b.bot(true,{...policy,attackBudget:enabled},true);return b.trace.at(-1);
    });
    if(JSON.stringify(commands[0].command)!==JSON.stringify(commands[1].command)){
     stats.changedMoves++;
     if(stats.examples.length<6)stats.examples.push({series:manifest,match:i+1,revision:r.revision,activeDon:v.self.activeDon,before:commands[0].command,after:commands[1].command,goal:commands[1].goalId});
    }
   }
   m.command(v.revision,r.command);stats.replayedActions++;
  }
 }
}
writeFileSync("data/training/opai-attack-budget-audit.json",JSON.stringify(stats,null,2)+"\n");console.log(stats.replayedActions,stats.positionsCompared,stats.changedMoves);
