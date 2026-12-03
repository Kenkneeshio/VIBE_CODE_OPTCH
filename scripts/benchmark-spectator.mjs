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
  const table = {index:i+1,match:createCatalogMatch(deck,deck,g.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder),
    offset:0,log:[],frames:[],boards:[],boardIds:new Map(),opponent:g.opponentSeat??g.astraSeat,deck:schedule.decks[i].name};
  capture(table,table.match.observe(),null);
  return table;
});
function card(c){return {id:c.cardNumber,name:c.name,power:c.power,cost:c.cost,rested:c.rested,don:c.don};}
function board(p){return {leader:card(p.leader),characters:p.board.map(card),stage:p.stage?card(p.stage):null,life:p.lifeCount,hand:p.handCount,
  deck:p.deckCount,trash:p.trash.length,activeDon:p.activeDon,restedDon:p.restedDon};}
function describe(cmd,v,after){
  const units=[v.self.leader,...v.self.board,v.opponent.leader,...v.opponent.board];
  const name=id=>units.find(c=>c.instanceId===id)?.name;
  if(cmd.type==="DECLARE_ATTACK")return (name(cmd.attackerInstanceId)??"Attacker")+" attacks "+(name(cmd.targetInstanceId)??"the target");
  if(cmd.type==="ATTACH_DON" && name(cmd.targetInstanceId))return "attaches "+(cmd.count??1)+" DON!! to "+name(cmd.targetInstanceId);
  if(cmd.type==="DECLARE_BLOCKER" && name(cmd.blockerInstanceId))return name(cmd.blockerInstanceId)+" blocks";
  if(["PLAY_CARD","USE_COUNTER","USE_COUNTER_EVENT"].includes(cmd.type)){
    // A legal play or counter publicly declares this specific card from the acting hand.
    const announced=v.self.hand.find(c=>c.instanceId===cmd.cardInstanceId);
    if(announced)return (cmd.type==="PLAY_CARD"?"plays ":"counters with ")+announced.name;
  }
  if(cmd.type==="ADVANCE_PHASE")return "advances to "+String(after.turnPhase).replaceAll("_"," ").toLowerCase();
  if(cmd.type==="SELECT_TARGET"){
    const named=(cmd.selectedInstanceIds??[]).map(name);
    if(named.length && named.every(Boolean))return "targets "+named.join(", ");
  }
  if(["PLAY_CARD","USE_COUNTER","USE_COUNTER_EVENT","ACTIVATE_EFFECT"].includes(cmd.type)){
    const pub=[...units, ...[after.self,after.opponent].flatMap(p=>[p.leader,...p.board,p.stage,...p.trash])].filter(Boolean);
    const source=pub.find(c=>c.instanceId===cmd.cardInstanceId);
    if(source)return ({PLAY_CARD:"plays ",USE_COUNTER:"counters with ",USE_COUNTER_EVENT:"counters with ",ACTIVATE_EFFECT:"activates "})[cmd.type]+source.name;
  }
  // Search, Life order and mulligan commands can contain hidden card identities.
  return cmd.type.toLowerCase().replaceAll("_"," ");
}
function capture(table,view,action){
  const other=view.activePlayer==="p1"?"p2":"p1";
  const players={[view.activePlayer]:board(view.self),[other]:board(view.opponent)};
  function boardId(player){
    const key=JSON.stringify(player);
    if(!table.boardIds.has(key)){
      table.boardIds.set(key,table.boards.length);
      table.boards.push(player);
    }
    return table.boardIds.get(key);
  }
  const state={revision:view.revision,turn:view.turn,phase:view.turnPhase,step:view.battleStep??view.phase,
    turnPlayer:view.turnPlayer,acting:view.activePlayer,winner:view.winner};
  table.frames.push({...state,p1:boardId(players.p1),p2:boardId(players.p2),action});
  table.current={...state,players};
}
function apply(t,raw){
  for(const line of raw.toString("utf8").trimEnd().split("\n")){
    if(!line)continue;
    const row=JSON.parse(line),v=t.match.observe();
    assert.equal(row.revision,v.revision);assert.equal(row.seat,v.activePlayer);
    t.match.command(v.revision,row.command);
    const after=t.match.observe();
    const action={revision:after.revision,turn:v.turn,seat:row.seat,type:row.command.type,action:describe(row.command,v,after)};
    t.log.push(action);
    if(t.log.length>14)t.log.shift();
    capture(t,after,action);
  }
}
function publish(t){
  const info={game:t.index,deck:t.deck,opponent:t.opponent,opponentName:schedule.opponentName??"Astra",localName:schedule.otherModel==="gpt-6.2-astra"?"Astra AI":schedule.arm==="self"?"Model A":"OPAI"};
  function write(suffix,data){
    const path=join(dest,t.index+suffix+".json"),tmp=path+"."+process.pid+".tmp";
    writeFileSync(tmp,JSON.stringify(data));renameSync(tmp,path);
  }
  if(t.current.winner)write(".replay",{...info,frames:t.frames,boards:t.boards});
  write("",{...info,...t.current,log:t.log,replayAvailable:Boolean(t.current.winner)});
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
