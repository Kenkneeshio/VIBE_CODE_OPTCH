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
const selectedGame=process.argv[4]===undefined?null:Number(process.argv[4]);
if(selectedGame!==null)assert(capture&&Number.isInteger(selectedGame)&&selectedGame>=1&&selectedGame<=schedule.gameCount);
const external=schedule.provider==="openrouter", opponent=external?"opponent":"astra", label=external?schedule.opponentName:"Astra";
const {model,sha256}=loadNeuralPolicy(schedule.neuralCheckpoint);
assert.equal(schedule.policySha256,sha256);
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const other=schedule.otherModel?"astra":"opai", otherLabel=schedule.otherModel?"Astra AI":"OPAI";
const summaries=[],artifacts=[];
for(const [i,game] of schedule.games.entries()){
  if(selectedGame!==null&&i+1!==selectedGame)continue;
  const seat=game.opponentSeat??game.astraSeat;
  const file=join(folder,"game-"+(i+1)+".jsonl.gz");
  const raw=capture?readFileSync(join(cache,i+".jsonl")):gunzipSync(readFileSync(file));
  const rows=raw.toString("utf8").trim().split("\n").map(JSON.parse);
  const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids));
  const match=createCatalogMatch(deck,deck,game.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  let astraChoices=0,secondPaidChoices=0,neuralChoices=0,forced=0,lastAttack,first;
  const offense={[other]:{leaderAttacks:0,characterAttacks:0},[opponent]:{leaderAttacks:0,characterAttacks:0}};
  for(const row of rows){
    const view=match.observe(),menu=view.legalActions,cmd=menu[row.index]?.command;
    if(!match.snapshot().state.pregame && !first)first=view.turnPlayer;
    assert.equal(row.revision,view.revision);
    assert.equal(row.seat,view.activePlayer);
    assert.deepEqual(JSON.parse(JSON.stringify(view)),row.view);
    assert.deepEqual(JSON.parse(JSON.stringify(cmd)),row.command);
    const astra=row.seat===seat;
    assert.equal(row.controller,astra?schedule.model:(schedule.otherModel??"localopaimodelv0"));
    if(astra || schedule.otherModel)assert.equal(row.effort,schedule.reasoning);
    else assert.equal(row.checkpoint,sha256);
    if(menu.length===1){assert.equal(row.source,"forced");forced++;}
    else if(astra || schedule.otherModel){
      assert.equal(row.source,astra?schedule.model:schedule.otherModel);
      assert(["reason","shortTerm","longTerm"].every(k=>typeof row[k]==="string"&&row[k].trim().length));
      const suggestion=neuralChoice(match,model,view);
      const index=menu.findIndex(a=>a.actionId===suggestion.actionId);
      assert(index>=0);
      const shadow={checkpoint:sha256,actionId:suggestion.actionId,index,agrees:index===row.index};
      if(row.shadow)assert.deepEqual(row.shadow,shadow);
      else if(capture)row.shadow={...shadow};
      if(astra)astraChoices++;else secondPaidChoices++;
    }else{
      assert.equal(row.source,"neural");
      assert.equal(menu[row.index].actionId,neuralChoice(match,model,view).actionId);
      neuralChoices++;
    }
    if(cmd.type==="DECLARE_ATTACK"){
      const actor=offense[astra?opponent:other];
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
  const a=seat==="p1"?0:1;
  summaries.push({game:i+1,leader:game.leader,name:schedule.decks[i].name,seed:game.seed,[external?"opponentSeat":"astraSeat"]:seat,
    first:first===seat?label:otherLabel,winner:view.winner===seat?label:otherLabel,winnerSeat:view.winner,
    turn:view.turn,actions:rows.length,[external?"opponentChoices":"astraChoices"]:astraChoices,neuralChoices,...(schedule.otherModel?{secondPaidChoices}:{}),forced,offense,
    final:{[other]:totals(state.players[1-a]),[opponent]:totals(state.players[a])},lastAttack});
  if(capture)artifacts.push([file,gzipSync(rows.map(r=>JSON.stringify(r)).join("\n")+"\n",{level:9})]);
}
assert.equal(summaries.length,selectedGame===null?schedule.gameCount:1);
const result={model:schedule.otherModel??"localopaimodelv0",...(schedule.otherModel?{shadowOnly:true}:{}),modelSha256:sha256,opponent:schedule.model,effort:schedule.reasoning,
  identicalStartingOrder:schedule.identicalOrder,wins:summaries.filter(g=>g.winner===otherLabel).length,games:summaries};
const target=join(folder,"results.json");
if(capture){
  const receipt=selectedGame===null?target:join(folder,"game-"+selectedGame+".result.json");
  artifacts.push([receipt,JSON.stringify(result,null,2)+"\n"]);
  for(const [path,content] of artifacts){const temp=path+"."+process.pid+".tmp";writeFileSync(temp,content);renameSync(temp,path);}
}else assert.deepEqual(read(target),result);
console.log(JSON.stringify(result,null,2));
