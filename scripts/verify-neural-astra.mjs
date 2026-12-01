import assert from "node:assert/strict";
import {readFileSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import {gzipSync,gunzipSync} from "node:zlib";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";
import {publicBattle} from "../neural-features.mjs";

const series=process.argv[2],capture=process.argv[3]==="--capture";
assert.match(series,/^[a-z0-9-]+$/);
const folder=join("data/training",series),cache=join(".cache",series);
const read=f=>JSON.parse(readFileSync(f,"utf8"));
const schedule=read(join(folder,"schedule.json"));
const {model,sha256}=loadNeuralPolicy(schedule.neuralCheckpoint);
assert.equal(schedule.policySha256,sha256);
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const summaries=[],artifacts=[];
for(const [i,game] of schedule.games.entries()){
  const file=join(folder,"game-"+(i+1)+".jsonl.gz");
  const raw=capture?readFileSync(join(cache,i+".jsonl")):gunzipSync(readFileSync(file));
  const rows=raw.toString("utf8").trim().split("\n").map(JSON.parse);
  const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids));
  const match=createCatalogMatch(deck,deck,game.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  let astraChoices=0,neuralChoices=0,forced=0,lastAttack,first;
  const offense={opai:{leaderAttacks:0,characterAttacks:0},astra:{leaderAttacks:0,characterAttacks:0}};
  for(const row of rows){
    const view=match.observe(),menu=view.legalActions,cmd=menu[row.index]?.command;
    if(!match.snapshot().state.pregame && !first)first=view.turnPlayer;
    assert.equal(row.revision,view.revision);
    assert.equal(row.seat,view.activePlayer);
    assert.deepEqual(JSON.parse(JSON.stringify(view)),row.view);
    assert.deepEqual(JSON.parse(JSON.stringify(cmd)),row.command);
    const astra=row.seat===game.astraSeat;
    assert.equal(row.controller,astra?schedule.model:"localopaimodelv0");
    if(astra)assert.equal(row.effort,schedule.reasoning);
    else assert.equal(row.checkpoint,sha256);
    if(menu.length===1){assert.equal(row.source,"forced");forced++;}
    else if(astra){
      assert.equal(row.source,schedule.model);
      assert(["reason","shortTerm","longTerm"].every(k=>typeof row[k]==="string"&&row[k].trim().length));
      astraChoices++;
    }else{
      assert.equal(row.source,"neural");
      assert.equal(menu[row.index].actionId,neuralChoice(match,model,view).actionId);
      neuralChoices++;
    }
    if(cmd.type==="DECLARE_ATTACK"){
      const actor=offense[astra?"astra":"opai"];
      if(cmd.targetInstanceId===view.opponent.leader.instanceId)actor.leaderAttacks++;
      else actor.characterAttacks++;
      const lineup=p=>[p.leader,...p.board];
      lastAttack={seat:row.seat,attacker:lineup(view.self).find(c=>c.instanceId===cmd.attackerInstanceId)?.name,
        target:lineup(view.opponent).find(c=>c.instanceId===cmd.targetInstanceId)?.name,revision:view.revision};
    }
    const battle=publicBattle(match);
    if(lastAttack&&battle.attackerInstanceId){
      lastAttack.attackPower=battle.attackerPower;lastAttack.defensePower=battle.defenderPower;
    }
    match.command(view.revision,cmd);
  }
  const view=match.observe(),state=match.snapshot().state;
  assert(view.winner,"Cannot publish an unfinished game");
  assert(first);
  const totals=p=>({life:p.life.length,hand:p.hand.length,deck:p.deck.length,characters:p.characters.filter(Boolean).length});
  const a=game.astraSeat==="p1"?0:1;
  summaries.push({game:i+1,leader:game.leader,name:schedule.decks[i].name,seed:game.seed,astraSeat:game.astraSeat,
    first:first===game.astraSeat?"Astra":"OPAI",winner:view.winner===game.astraSeat?"Astra":"OPAI",winnerSeat:view.winner,
    turn:view.turn,actions:rows.length,astraChoices,neuralChoices,forced,offense,
    final:{opai:totals(state.players[1-a]),astra:totals(state.players[a])},lastAttack});
  if(capture)artifacts.push([file,gzipSync(raw,{level:9})]);
}
assert.equal(summaries.length,schedule.gameCount);
const result={model:"localopaimodelv0",modelSha256:sha256,opponent:schedule.model,effort:schedule.reasoning,
  identicalStartingOrder:schedule.identicalOrder,wins:summaries.filter(g=>g.winner==="OPAI").length,games:summaries};
const target=join(folder,"results.json");
if(capture){
  artifacts.push([target,JSON.stringify(result,null,2)+"\n"]);
  for(const [path,content] of artifacts){writeFileSync(path+".tmp",content);renameSync(path+".tmp",path);}
}else assert.deepEqual(read(target),result);
console.log(JSON.stringify(result,null,2));
