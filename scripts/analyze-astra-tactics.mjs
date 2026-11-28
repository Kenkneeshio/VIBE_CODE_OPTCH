import {readFileSync, writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck, createCatalogMatch, hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const json=path=>JSON.parse(readFileSync(path));
const loadout=json("scripts/astra-mirror-30.json");
const cards=json("data/cards.json"), prints=json("data/oppp-print-codes.json");
const ids=new Set(Object.keys(cards));
const policy=json(process.argv[2] || "data/local-action-policy.json");
const oldPolicy={...policy,tactics:false}, challenger={...policy,tactics:true};
const rows=gunzipSync(readFileSync("data/training/astra-mirror-30.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
const stats={};
const missedFinishes=[];
for(const [game,start] of loadout.games.entries()){
  const list=loadout.decks.find(d=>d.leader===start.leader);
  const deck=catalogDeck(readDeck(list.text,cards,prints,ids));
  const match=createCatalogMatch(deck,deck,start.seed,"coin");
  for(const row of rows.filter(r=>r.game===game)){
    if(row.source===loadout.model){
      const stat=stats[row.command.type]??={positions:0,oldExact:0,newExact:0,oldType:0,newType:0};
      stat.positions++;
      // Branch from the teacher's board each time. Never feed a bot choice back into the recording.
      for(const [key,model] of [["old",oldPolicy],["new",challenger]]){
        const branch=hydrate(structuredClone(match.snapshot()));
        branch.bot(true,model);
        const move=branch.trace.at(-1).command;
        if(move.type===row.command.type)stat[key+"Type"]++;
        if(JSON.stringify(move)===JSON.stringify(row.command))stat[key+"Exact"]++;
      }
    }
    if(row.source==="local"){
      const view=match.observe();
      if(view.opponent.lifeCount===0){
        const attacks=view.legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" &&
          a.command.targetInstanceId===view.opponent.leader.instanceId);
        for(const a of attacks){
          const branch=hydrate(structuredClone(match.snapshot()));
          let after=branch.act(view.revision,a.actionId);
          while(!after.winner && after.legalActions.length===1 && after.legalActions[0].command.type==="PASS")
            after=branch.act(after.revision,after.legalActions[0].actionId);
          if(after.winner===view.activePlayer){
            missedFinishes.push({game,revision:row.revision,played:row.command,winningAttack:a.command});
            break;
          }
        }
      }
    }
    match.command(row.revision,row.command);
  }
  assert.equal(match.observe().winner,start.astraSeat);
}
writeFileSync("data/training/astra-tactics-agreement.json",JSON.stringify(stats,null,2)+"\n");
writeFileSync("data/training/astra-missed-finishes.json",JSON.stringify(missedFinishes,null,2)+"\n");
console.log("Unavoidable immediate wins missed",missedFinishes.length);
console.table(stats);
