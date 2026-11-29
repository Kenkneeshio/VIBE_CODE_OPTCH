/** Re-plan after each action. Only use public attackers and currently legal Leader attacks. */
export function attackBudget(view, planned) {
  if(view.prompt || view.battleStep || !["DECLARE_ATTACK","ATTACH_DON","ADVANCE_PHASE"].includes(planned.type))return;
  const {self,opponent,legalActions}=view;
  const leader=opponent.leader;
  if(opponent.lifeCount>1 || (planned.type==="DECLARE_ATTACK" && planned.targetInstanceId!==leader.instanceId))return;
  const field=[self.leader,...self.board];
  const lines=legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===leader.instanceId)
    .map(action=>{
      const card=field.find(c=>c.instanceId===action.command.attackerInstanceId);
      const attach=legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===card.instanceId);
      return {action,card,attach,cost:Math.max(0,Math.ceil((leader.power-card.power)/1000))};
    }).filter(x=>!x.cost || x.attach).sort((a,b)=>a.cost-b.cost);
  // Each attacker can make one ordinary attack. Buying the cheapest deficits first
  // maximizes the number of distinct attackers reaching the Leader's current power.
  let remaining=self.activeDon;
  const ready=[],funded=[];
  for(const line of lines){
    if(line.cost>remaining)break;
    remaining-=line.cost;
    (line.cost?funded:ready).push(line);
  }
  if(planned.type==="ATTACH_DON" && !ready.some(x=>x.card.instanceId===planned.targetInstanceId))return;
  if(planned.type==="ADVANCE_PHASE" && ready.length)return {action:ready[0].action,
    goal:"Use an available Leader attack before voluntarily ending the turn.",goalId:"use-live-attack"};
  if(ready.length && funded.length && remaining===0){
    return {action:ready.find(x=>x.card.instanceId===planned.attackerInstanceId)?.action || ready[0].action,
      goal:"Attack at live power now and reserve enough DON!! to make another attacker reach the Leader.",goalId:"reserve-attack-budget"};
  }
  if(!ready.length && funded.length)return {action:funded[0].attach,
    goal:"Bring the cheapest legal attacker up to the Leader's power before attacking.",goalId:"fund-live-attack"};
}
