import assert from "node:assert/strict";
import {openSync,closeSync,readSync,statSync,readFileSync,existsSync,mkdirSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {setTimeout as wait} from "node:timers/promises";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const series=process.argv[2];assert.match(series,/^[a-z0-9-]+$/);
const archive=join("data/training",series),dir=join("runtime/benchmark-journals",series),dest=join(process.env.OPAI_SPECTATOR_DIR??"public/benchmark-tables",series);
const read=f=>JSON.parse(readFileSync(f));
const schedule=read(join(archive,"schedule.json")),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
mkdirSync(dest,{recursive:true});
const tables=schedule.games.map((g,i)=>{
  const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids));
  return {index:i+1,match:createCatalogMatch(deck,deck,g.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder),
    offset:0,log:[],opponent:g.opponentSeat??g.astraSeat,deck:schedule.decks[i].name};
});
function card(c){return {id:c.cardNumber,name:c.name,power:c.power,cost:c.cost,rested:c.rested,don:c.don};}
function board(p){return {leader:card(p.leader),characters:p.board.map(card),stage:p.stage?card(p.stage):null,life:p.lifeCount,hand:p.handCount,
  deck:p.deckCount,trash:p.trash.length,activeDon:p.activeDon,restedDon:p.restedDon};}
function describe(cmd,v,after){
  const units=[v.self.leader,...v.self.board,v.opponent.leader,...v.opponent.board];
  const name=id=>units.find(c=>c.instanceId===id)?.name;
  if(cmd.type==="DECLARE_ATTACK")return (name(cmd.attackerInstanceId)??"Attacker")+" attacks "+(name(cmd.targetInstanceId)??"the target");
  if(cmd.type==="ATTACH_DON" && name(cmd.targetInstanceId))return "attaches DON!! to "+name(cmd.targetInstanceId);
  if(cmd.type==="DECLARE_BLOCKER" && name(cmd.blockerInstanceId))return name(cmd.blockerInstanceId)+" blocks";
  if(["PLAY_CARD","USE_COUNTER","ACTIVATE_EFFECT"].includes(cmd.type)){
    const pub=[...units, ...[after.self,after.opponent].flatMap(p=>[p.leader,...p.board,p.stage,...p.trash])].filter(Boolean);
    const source=pub.find(c=>c.instanceId===cmd.cardInstanceId);
    if(source)return ({PLAY_CARD:"plays ",USE_COUNTER:"counters with ",ACTIVATE_EFFECT:"activates "})[cmd.type]+source.name;
  }
  // Search, Life order and mulligan commands can contain hidden card identities.
  return cmd.type.toLowerCase().replaceAll("_"," ");
}
function apply(t,raw){
  for(const line of raw.toString("utf8").trimEnd().split("\n")){
    if(!line)continue;
    const row=JSON.parse(line),v=t.match.observe();
    assert.equal(row.revision,v.revision);assert.equal(row.seat,v.activePlayer);
    t.match.command(v.revision,row.command);
    t.log.push({revision:v.revision+1,turn:v.turn,seat:row.seat,action:describe(row.command,v,t.match.observe())});
    if(t.log.length>14)t.log.shift();
  }
}
function publish(t){
  const v=t.match.observe(),other=v.activePlayer==="p1"?"p2":"p1";
  const frame={game:t.index,deck:t.deck,revision:v.revision,turn:v.turn,phase:v.turnPhase,step:v.battleStep??v.phase,
    turnPlayer:v.turnPlayer,acting:v.activePlayer,winner:v.winner,opponent:t.opponent,opponentName:schedule.opponentName??"Astra",
    players:{[v.activePlayer]:board(v.self),[other]:board(v.opponent)},log:t.log};
  const path=join(dest,t.index+".json"),tmp=path+"."+process.pid+".tmp";
  writeFileSync(tmp,JSON.stringify(frame));renameSync(tmp,path);
}
function update(t){
  if(t.match.observe().winner)return;
  const file=join(dir,(t.index-1)+".jsonl");
  if(!existsSync(file)){
    const zip=join(archive,"game-"+t.index+".jsonl.gz");
    if(existsSync(zip)&&!t.offset){apply(t,gunzipSync(readFileSync(zip)));publish(t);}
    return;
  }
  const size=statSync(file).size;if(size<=t.offset)return;
  const data=Buffer.alloc(size-t.offset),fd=openSync(file,"r");
  let bytes;try{bytes=readSync(fd,data,0,data.length,t.offset);}finally{closeSync(fd);}
  const end=data.subarray(0,bytes).lastIndexOf(10)+1;if(!end)return;
  apply(t,data.subarray(0,end));t.offset+=end;publish(t);
}
do{
  for(const t of tables)update(t);
  if(process.argv.includes("--once")||tables.every(t=>t.match.observe().winner))break;
  await wait(900);
}while(true);
