import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=p=>JSON.parse(readFileSync(p));
const cards=read("data/cards.json"),ids=new Set(Object.keys(cards)),prints=read("data/oppp-print-codes.json");
function analyze(series){
 const path="data/training/"+series,schedule=read(path+"/schedule.json");
 const rows=gunzipSync(readFileSync(path+"/decisions.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
 const counters=()=>({attacks:0,leaderAttacks:0,belowTargetPower:0,zeroLifeLeaderAttacks:0,
   donAttached:0,characterCounters:0,plays:0,numericChoices:0,zeroChosen:0,earlyLifePasses:0,earlyLifeResponses:0});
 const aggregate={"OPAI":counters(),"Astra AI":counters()},ends=[];
 for(const [i,setup] of schedule.games.entries()){
   const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids)),m=createCatalogMatch(deck,deck,setup.seed,"coin");
   let last;
   for(const row of rows.filter(r=>r.match===i+1)){
     const v=m.observe(),c=row.command,side=v.activePlayer===setup.astraSeat?"Astra AI":"OPAI",s=aggregate[side],battle=m.snapshot().state.turn.battle;
     if(c.type==="DECLARE_ATTACK"){
       const own=[v.self.leader,...v.self.board].find(x=>x.instanceId===c.attackerInstanceId);
       const target=[v.opponent.leader,...v.opponent.board].find(x=>x.instanceId===c.targetInstanceId);
       const leader=target===v.opponent.leader;s.attacks++;s.leaderAttacks+=Number(leader);
       s.belowTargetPower+=Number(own.power<target.power);s.zeroLifeLeaderAttacks+=Number(leader && !v.opponent.lifeCount);
       last={attacker:side,power:own.power,targetPower:target.power,leader,attackingCharacters:v.self.board.length,defendingCharacters:v.opponent.board.length,defendingHand:v.opponent.handCount};
     }
     if(c.type==="ATTACH_DON")s.donAttached+=c.count;
     if(c.type==="USE_COUNTER")s.characterCounters++;
     if(c.type==="PLAY_CARD")s.plays++;
     if(c.choiceId?.startsWith("choose-value:")){s.numericChoices++;s.zeroChosen+=Number(c.choiceId==="choose-value:0");}
     if(v.battleStep==="COUNTER_STEP" && battle?.targetInstanceId===v.self.leader.instanceId && v.self.lifeCount>=2 &&
       battle.attackerPower>=battle.defenderPower && v.legalActions.some(a=>a.command.type==="USE_COUNTER")){
       s.earlyLifeResponses++;s.earlyLifePasses+=Number(c.type==="PASS");
     }
     m.command(row.revision,c);
   }
   const v=m.observe();assert.ok(v.winner);ends.push({deck:schedule.decks[i].name,winner:v.winner===setup.astraSeat?"Astra AI":"OPAI",lastAttack:last});
 }
 return {version:schedule.version,aggregate,ends};
}
for(const series of process.argv.slice(2)){
 const report=analyze(series);writeFileSync("data/training/"+series+"/strategy-analysis.json",JSON.stringify(report,null,2)+"\n");
 console.table(report.aggregate);
}
