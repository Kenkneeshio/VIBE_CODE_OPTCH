/** Only unconditional, positive Counter Events with a single friendly power boost.
 * Conditional targets, extra costs and secondary effects require separate evaluation.
 */
export function battleCounterBoost(schema){
  const effects=schema?.effects?.filter(e=>e.trigger?.keyword==="COUNTER_EVENT");
  if(effects?.length!==1)return 0;
  const [e]=effects;
  if(Object.keys(e).some(k=>!["id","category","trigger","actions"].includes(k)) || e.actions?.length!==1)return 0;
  const [a]=e.actions,t=a.target;
  if(a.type!=="MODIFY_POWER" || t?.controller!=="SELF" || t.type!=="LEADER_OR_CHARACTER" ||
    Object.keys(t).some(k=>!["controller","type","count"].includes(k)) ||
    a.duration?.type!=="THIS_BATTLE" || !(a.params?.amount>0))return 0;
  return a.params.amount;
}

export function surviveLeaderAttack(view,battle,schemaFor){
  if(!battle || view.self.lifeCount!==0 || view.self.leader.instanceId!==battle.targetInstanceId ||
    battle.attackerPower<battle.defenderPower)return;
  const result=(action,goal)=>({action,goal,goalId:"survive-leader-attack"});
  if(view.prompt)return;
  if(view.battleStep==="BLOCK_STEP"){
    const blocks=view.legalActions.filter(a=>a.command.type==="DECLARE_BLOCKER");
    if(!blocks.length)return;
    const power=id=>view.self.board.find(c=>c.instanceId===id).power;
    const ranked=blocks.toSorted((a,b)=>{
      const x=power(a.command.blockerInstanceId),y=power(b.command.blockerInstanceId);
      return Number(y>battle.attackerPower)-Number(x>battle.attackerPower)||x-y;
    });
    return result(ranked[0],"Redirect the attack away from the Leader at zero Life.");
  }
  if(view.battleStep!=="COUNTER_STEP")return;
  const need=battle.attackerPower-battle.defenderPower+1;
  const hand=new Map(view.self.hand.map(c=>[c.instanceId,c]));
  const paths=new Map([["0/0",{power:0,don:0,moves:[]}]]);
  let best;
  const better=(a,b)=>!b || a.moves.length<b.moves.length || (a.moves.length===b.moves.length &&
    (a.don<b.don || (a.don===b.don && a.power<b.power)));
  for(const action of view.legalActions){
    const c=action.command,card=hand.get(c.cardInstanceId);
    if(!card || c.counterTargetInstanceId!==battle.targetInstanceId)continue;
    const event=c.type==="USE_COUNTER_EVENT";
    const power=event?battleCounterBoost(schemaFor(card.cardNumber)):c.type==="USE_COUNTER"?card.counter:0;
    if(!(power>0))continue;
    for(const path of [...paths.values()]){
      const don=path.don+(event?card.cost:0);
      if(don>view.self.activeDon)continue;
      const next={power:path.power+power,don,moves:[...path.moves,action]};
      if(next.power>=need){if(better(next,best))best=next;continue;}
      const key=next.power+"/"+don;
      if(better(next,paths.get(key)))paths.set(key,next);
    }
  }
  if(best)return result(best.moves[0],"Defend the Leader with "+best.power+" Counter power across "+
    best.moves.length+" card(s), spending "+best.don+" active DON!!.");
}
/** Re-evaluate remaining attackers after every battle decision. Spend ordinary
 * Counters only when they can change the result or have an independent effect.
 */
export function reserveDefense(view,battle,planned){
  if(!battle || view.prompt || view.self.leader.instanceId!==battle.targetInstanceId ||
    view.self.lifeCount===0 || battle.defenderPower>battle.attackerPower)return;
  const pass=view.legalActions.find(a=>a.command.type==="PASS");
  if(!pass)return;
  const preserve=(goalId,goal)=>({action:pass,goalId,goal});
  if(view.battleStep==="COUNTER_STEP" && planned.type==="USE_COUNTER"){
    if(view.legalActions.some(a=>a.command.type==="USE_COUNTER_EVENT"))return;
    const eligible=new Set(view.legalActions.filter(a=>a.command.type==="USE_COUNTER" &&
      a.command.counterTargetInstanceId===battle.targetInstanceId).map(a=>a.command.cardInstanceId));
    const power=view.self.hand.filter(c=>eligible.has(c.instanceId)).reduce((sum,c)=>sum+(c.counter||0),0);
    if(power+battle.defenderPower<=battle.attackerPower)return preserve("avoid-unsavable-counter","Even all eligible symbol Counters leave the attack at or above the Leader's power.");
  }
  if(view.battleStep!=="BLOCK_STEP" || planned.type!=="DECLARE_BLOCKER")return;
  if(view.legalActions.filter(a=>a.command.type==="DECLARE_BLOCKER").length!==1)return;
  const opp=[view.opponent.leader,...view.opponent.board],attacker=opp.find(c=>c.instanceId===battle.attackerInstanceId);
  if(!attacker || /Double Attack|Banish/i.test(attacker.effect||""))return;
  const later=opp.some(c=>c.instanceId!==attacker.instanceId && !c.rested && !c.enteredThisTurn && c.power>=battle.attackerPower+2000);
  if(later && view.self.lifeCount>=1)return preserve("reserve-blocker","Take this survivable Life hit and keep the last blocker for a larger ready attacker.");
}
