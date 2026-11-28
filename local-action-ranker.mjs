const band=(x,thresholds)=>thresholds.filter(t=>x>=t).length;
export function decisionFeatures(view,action){
  const c=action.command, me=view.self,opp=view.opponent;
  const own=[me.leader,...me.board,...me.hand,...(me.stage?[me.stage]:[])];
  const enemy=[opp.leader,...opp.board,...(opp.stage?[opp.stage]:[])];
  const get=id=>id && [...own,...enemy].find(x=>x.instanceId===id);
  const actor=get(c.cardInstanceId || c.attackerInstanceId || c.blockerInstanceId);
  const target=get(c.targetInstanceId || c.counterTargetInstanceId || c.selectedInstanceIds?.[0]);
  const type=c.type,phase=view.phase;
  const tokens=[type,type+"/"+phase,type+"/life"+Math.min(3,me.lifeCount),type+"/enemyLife"+Math.min(2,opp.lifeCount),
    type+"/don"+band(me.activeDon,[1,3,6,9]),type+"/hand"+band(me.handCount,[2,4,7]),type+"/board"+band(me.board.length,[1,3,5])];
  if(actor) tokens.push(type+"/card/"+actor.cardNumber,type+"/cost"+actor.cost,type+"/counter"+(actor.counter||0),
    type+"/pwr"+band(actor.power,[4000,5000,6000,8000]));
  if(target){
    const role=target.instanceId===me.leader.instanceId?"ownLeader":target.instanceId===opp.leader.instanceId?"enemyLeader":enemy.includes(target)?"enemyCharacter":"ownCard";
    tokens.push(type+"/"+role,type+"/target/"+target.cardNumber,type+"/rest"+Number(target.rested));
    if(actor && type==="DECLARE_ATTACK")tokens.push("attackgap/"+role+"/"+Math.sign(actor.power-target.power));
  }
  if(c.choiceId)tokens.push("choice/"+c.choiceId);
  if(c.effectId)tokens.push("activate/"+c.effectId);
  if(c.type==="ARRANGE_TOP_CARDS")tokens.push("keep/"+c.keptCardInstanceIds?.length,"destination/"+c.destination);
  if(c.type==="SELECT_TARGET")tokens.push("pick/"+c.selectedInstanceIds.length);
  if(c.type==="REVEAL_TRIGGER")tokens.push("trigger/"+c.reveal);
  return tokens;
}
// A specialist selects the card within an action type the baseline already chose.
// Preserve action-type ordering and all legality checks in the existing bot.
export function rankedChoice(view,model,preferredType){
  if(!model || !["PLAY_CARD","DECLARE_ATTACK","ATTACH_DON","USE_COUNTER"].includes(preferredType))return;
  const candidates=view.legalActions.filter(a=>a.command.type===preferredType);
  if(candidates.length<2)return;
  const scores=candidates.map(a=>({a,score:decisionFeatures(view,a).reduce((s,k)=>s+(model[k]||0),0)}))
    .sort((a,b)=>b.score-a.score);
  if(scores[0].score-scores[1].score<0.4)return;
  return scores[0].a;
}
export function donKey(view,id){
  const attacker=[view.self.leader,...view.self.board].find(c=>c.instanceId===id);
  const diff=attacker.power-view.opponent.leader.power;
  const power=diff<0?"behind":diff===0?"even":diff===1000?"up1":"up2+";
  return [view.self.activeDon>=3?"3+":"1-2",view.opponent.lifeCount<=1?"late":"early",power].join("/");
}
export function preferDon(view,action,table){
  if(!table || action.type!=="DECLARE_ATTACK" || action.targetInstanceId!==view.opponent.leader.instanceId)return;
  const bin=table[donKey(view,action.attackerInstanceId)];
  if(!bin || bin.attach<3 || bin.attach<=bin.attack)return;
  return view.legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===action.attackerInstanceId);
}

export function counterDecisionKey(battle,view){
  if(!battle || view.battleStep!=="COUNTER_STEP")return;
  const leader=battle.targetInstanceId===view.self.leader.instanceId;
  const gap=battle.attackerPower-battle.defenderPower;
  return [leader?"leader":"character",Math.min(3,view.self.lifeCount),
    gap<0?"safe":gap===0?"tie":gap<=2000?"close":"large"].join("/");
}
export function conserveCounter(battle,view,table){
  if(!battle || !table || !view.legalActions.some(a=>a.command.type==="USE_COUNTER"))return false;
  if(!view.self.lifeCount && battle.targetInstanceId===view.self.leader.instanceId &&
     battle.attackerPower>=battle.defenderPower)return false;
  const bin=table[counterDecisionKey(battle,view)];
  return bin?.pass>=4 && bin.pass>=2*(bin.spend || 0);
}
