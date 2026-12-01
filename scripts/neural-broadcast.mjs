import {writeFileSync,renameSync} from "node:fs";
import {join,basename} from "node:path";
function unit(c){
  return {id:c.instanceId,code:c.cardNumber,name:c.name,power:c.power,rested:!!c.rested,don:c.don||0};
}
function side(p){
  return {leader:unit(p.leader),board:p.board.map(unit),stage:p.stage?unit(p.stage):null,life:p.lifeCount,
    hand:p.handCount,draw:p.deckCount,trash:p.trash.length,don:p.activeDon,restedDon:p.restedDon};
}
// Only the two public fields are broadcast. A menu label can contain private search results.
export function broadcastFrame(before,after,command){
  const seat=before.activePlayer;
  const fields=[before.self.leader,...before.self.board,before.opponent.leader,...before.opponent.board];
  const own=[...fields,...before.self.hand];
  const src=own.find(c=>c.instanceId===(command.attackerInstanceId??command.cardInstanceId??command.blockerInstanceId));
  const target=fields.find(c=>c.instanceId===(command.targetInstanceId??command.counterTargetInstanceId));
  const names={DECLARE_ATTACK:"attacks "+(target?.name??"the opponent"),PLAY_CARD:"plays "+(src?.name??"a card"),
    USE_COUNTER:"counters with "+(src?.name??"a card"),USE_COUNTER_EVENT:"uses a Counter Event",
    DECLARE_BLOCKER:"blocks with "+(src?.name??"a Character"),ATTACH_DON:"attaches "+command.count+" DON!! to "+(target?.name??"a card"),
    ADVANCE_PHASE:"advances the phase",PASS:"passes",ACTIVATE_EFFECT:"activates an effect",REVEAL_TRIGGER:"resolves a Trigger"};
  return {turn:before.turn,phase:before.battleStep||before.turnPhase||before.phase,actor:seat,type:command.type,
    text:(command.type==="DECLARE_ATTACK"?(src?.name??before.self.leader.name):before.self.leader.name)+" "+(names[command.type]??"resolves a choice"),
    source:src?.instanceId,target:target?.instanceId,winner:after.winner,
    sides:(after.activePlayer==="p1"?[after.self,after.opponent]:[after.opponent,after.self]).map(side)};
}
export function publishFrames(directory,frames,deal,name="featured-match.json"){
  const file=join(directory,name),tmp=file+".tmp";
  try{writeFileSync(tmp,JSON.stringify({deal:basename(deal),group:deal,frames}));renameSync(tmp,file);}
  catch(error){if(!["EBUSY","EPERM","EACCES"].includes(error.code))throw error;}
}
