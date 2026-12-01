import {readFileSync,writeFileSync,readdirSync,existsSync} from "node:fs";
import {join,dirname,basename} from "node:path";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {createStoreMatch} from "../team-match.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(p)),cards=load("data/cards.json"),ids=new Set(Object.keys(cards)),prints=load("data/oppp-print-codes.json");
const presets=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):e.name.endsWith(".jsonl")?[join(dir,e.name)]:[]);}
const hist={},actions={};let decisions=0;
for(const file of files(".cache/teacher-games/gpt-6.2-astra")){
  const [header,...rows]=readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
  const manifest=join(dirname(file),"entrants.json"),lists=existsSync(manifest)?load(manifest):presets;
  const decks=header.builds.map(n=>catalogDeck(readDeck(lists.find(b=>b.name===n).text,cards,prints,ids)));
  const team=decks.length===4;
  const match=team?createStoreMatch(...decks,header.seed,1+parseInt(basename(file))%2,true):createCatalogMatch(...decks,header.seed);
  for(const row of rows){
    if(row.source==="gpt-6.2-astra"){
      const v=match.observe(),cmd=row.command;
      assert.deepEqual(JSON.parse(JSON.stringify(v.legalActions[row.chosen].command)),cmd);
      decisions++;actions[cmd.type]=(actions[cmd.type]||0)+1;
      const snap=match.snapshot();
      const state=team?snap.tables[v.activeTable-1].state:snap.state;
      const battle=state.turn.battle;
      if(!state.pendingPrompt && battle && v.legalActions.some(a=>["USE_COUNTER","USE_COUNTER_EVENT"].includes(a.command.type))){
        const key=defenseKey(battle,v.self.leader.instanceId,v.self.lifeCount);
        const counts=hist[key]??={pass:0,spend:0};
        counts[cmd.type==="PASS"?"pass":"spend"]++;
      }
    }
    match.command(row.rev,row.command);
  }
}
console.log(JSON.stringify({decisions,actions,hist},null,2));
writeFileSync("data/local-defense-policy.json",JSON.stringify({decisions,hist},null,2)+"\n");
import {defenseKey} from "../local-defense.mjs";

