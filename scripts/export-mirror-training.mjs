import {readFileSync,writeFileSync,existsSync,mkdirSync} from "node:fs";
import {counterDecisionKey} from "../local-action-ranker.mjs";
import {gzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const dir=".cache/astra-mirror-30", load=p=>JSON.parse(readFileSync(p)),manifest=load("scripts/astra-mirror-30.json");
const cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const deckFor=id=>catalogDeck(readDeck(manifest.decks.find(d=>d.leader===id).text,cards,prints,ids));
const defenseTable={};
const decisions=[],games=[];const clean=x=>JSON.parse(JSON.stringify(x));
for(const [game,setup] of manifest.games.entries()){
 const file=dir+"/"+game+".jsonl";if(!existsSync(file))continue;
 const deck=deckFor(setup.leader),m=createCatalogMatch(deck,deck,setup.seed,"coin",manifest.optionsVersion ?? 1);
 let lastAttack, firstSeat;
 for(const line of readFileSync(file,"utf8").trim().split("\n").filter(Boolean)){
  const r=JSON.parse(line),view=m.observe();assert.equal(view.revision,r.revision);assert.equal(view.activePlayer,r.seat);
  if(r.source===manifest.model){
    assert.equal(view.activePlayer,setup.astraSeat);
    assert.deepEqual(clean(view.legalActions[r.index].command),r.command);
    assert.deepEqual(clean(view),r.view);
    const key=counterDecisionKey(m.snapshot().state.turn.battle,view);
    if(key && ["PASS","USE_COUNTER","USE_COUNTER_EVENT"].includes(r.command.type) &&
       view.legalActions.some(a=>a.command.type==="USE_COUNTER") && view.legalActions.some(a=>a.command.type==="PASS")){
      const bin=defenseTable[key]??={pass:0,spend:0};
      bin[r.command.type==="PASS"?"pass":"spend"]++;
    }
  }
  if(!firstSeat && !m.snapshot().state.pregame)firstSeat=view.turnPlayer;
  if(r.command.type==="DECLARE_ATTACK"){
    lastAttack={attacker:view.activePlayer,revision:r.revision,turn:view.turn,life:view.self.lifeCount,
      defendingLife:view.opponent.lifeCount,attackingCharacters:view.self.board.length,
      defendingCharacters:view.opponent.board.length,defendingHand:view.opponent.handCount,
      targetIsLeader:r.command.targetInstanceId===view.opponent.leader.instanceId,responses:[]};
  } else if(lastAttack && view.activePlayer!==lastAttack.attacker && view.battleStep) {
    const b=m.snapshot().state.turn.battle;
    lastAttack.responses.push({step:view.battleStep,chosen:r.command.type,
      offered:[...new Set(view.legalActions.map(a=>a.command.type))],
      attackPower:b?.attackerPower,defensePower:b?.defenderPower});
  }
  decisions.push({game,...r,battle:m.snapshot().state.turn.battle});
  m.command(r.revision,r.command);
 }
 const v=m.observe();games.push({game,...setup,winner:v.winner,revision:v.revision,turn:v.turn,firstSeat,lastAttack});
}
const byDeck=new Map(manifest.decks.map(d=>[d.leader,d.name.split(" · ")[0]]));
const completed=games.filter(g=>g.winner);
function summaryRow(g){
 const h=g.lastAttack, power=h?.responses.at(-1);
 const side=seat=>seat===g.astraSeat?"Astra":"Local";
 return [byDeck.get(g.leader),g.game%3+1,side(g.firstSeat),side(g.winner),g.turn,
  h?.life,h?.defendingLife,h?.attackingCharacters+"–"+h?.defendingCharacters,
  power?.attackPower+" vs "+power?.defensePower].join(" | ");
}
const summary=["| Deck | Game | First | Winner | Turn | Attacker Life | Defender Life | Characters A–D | Final attack vs defense |",
 "|---|---:|---|---|---:|---:|---:|---:|---:|",...completed.map(g=>"| "+summaryRow(g)+" |")].join("\n");
if(process.argv.includes("--fit-defense")){writeFileSync(dir+"/defense.json",JSON.stringify(defenseTable));process.exit(0);}
if(process.argv.includes("--progress")){console.log(summary);process.exit(0);}
assert.equal(games.filter(g=>g.winner).length,30,"Export after all 30 games finish");
writeFileSync(dir+"/defense.json",JSON.stringify(defenseTable));
mkdirSync("data/training",{recursive:true});
writeFileSync("data/training/astra-mirror-summary.md",summary+"\n");
writeFileSync("data/training/astra-mirror-30.jsonl.gz",gzipSync(decisions.map(JSON.stringify).join("\n")+"\n",{level:9}));
const updates=existsSync(dir+"/validation.jsonl")?readFileSync(dir+"/validation.jsonl","utf8").trim().split("\n").map(JSON.parse):[];
const policyUpdates=readFileSync(dir+"/per-game.jsonl","utf8").trim().split("\n").map(JSON.parse);
const policies=policyUpdates.map(update=>({...update,policy:load(dir+"/policy-"+update.version+".json")}));
writeFileSync("data/training/astra-mirror-checkpoints.jsonl.gz",gzipSync(policies.map(row=>JSON.stringify(row)).join("\n")+"\n",{level:9}));
const reasonCount=decisions.filter(d=>d.source===manifest.model && d.reason).length;
const result={policyUpdates,reasonCount,model:manifest.model,reasoning:manifest.reasoning,paidGames:games.length,
 astraWins:games.filter(g=>g.winner===g.astraSeat).length,localWins:games.filter(g=>g.winner!==g.astraSeat).length,
 labeledDecisions:decisions.filter(d=>d.source===manifest.model).length,updates,games};
writeFileSync("data/training/astra-mirror-results.json",JSON.stringify(result,null,2)+"\n");
console.log(result.paidGames,"finished;",result.labeledDecisions,"verified Astra choices");
