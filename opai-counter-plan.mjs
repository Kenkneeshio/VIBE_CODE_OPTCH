/** Find a complete defense using only offered Character Counters on the attacked target. */
export function planCounters(view,battle,planned){
  if(!battle || view.battleStep!=="COUNTER_STEP" || planned.type!=="USE_COUNTER")return;
  const need=battle.attackerPower-battle.defenderPower+1;
  if(need<=0)return;
  const hand=new Map(view.self.hand.map(c=>[c.instanceId,c]));
  const paymentOptions=view.legalActions.filter(a=>a.command.type==="USE_COUNTER" &&
    a.command.counterTargetInstanceId===battle.targetInstanceId);
  const reachable=new Map([[0,{moves:[],keepValue:0}]]);
  let best;
  const better=(a,b)=>!b || a.moves.length<b.moves.length || (a.moves.length===b.moves.length &&
    (a.total<b.total || (a.total===b.total && a.keepValue<b.keepValue)));
  for(const option of paymentOptions){
    const card=hand.get(option.command.cardInstanceId);
    if(!(card?.counter>0))continue;
    const duplicate=view.self.hand.some(c=>c.instanceId!==card.instanceId && c.cardNumber===card.cardNumber);
    for(const [sum,path] of [...reachable]){
      const total=sum+card.counter;
      const candidate={moves:[...path.moves,option],total,keepValue:path.keepValue+(duplicate?0:1)};
      if(total>=need){if(better(candidate,best))best=candidate;}
      else if(better(candidate,reachable.get(total)))reachable.set(total,candidate);
    }
  }
  if(!best)return;
  return {action:best.moves[0],goalId:"plan-counter-payment",
    goal:"Cover the "+(need-1)+" power gap with "+best.moves.length+" Character Counter(s) totaling "+best.total+"; preserve surplus Counter power and unique cards where possible."};
}
