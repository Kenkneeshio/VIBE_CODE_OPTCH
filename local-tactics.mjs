/** Resolve tactical choices using only the acting seat's visible cards. */
export function tacticalChoice(view, battle, planned) {
  const options=view.legalActions;
  const {self,opponent}=view;
  if(planned.type==="ARRANGE_TOP_CARDS"){
    const search=options.filter(a=>a.command.type===planned.type && a.command.destination===planned.destination);
    return search.find(a=>a.command.keptCardInstanceIds.length===1 && !planned.keptCardInstanceIds.length);
  }
  if(view.prompt)return;
  if(battle && view.battleStep==="COUNTER_STEP"){
    const pass=options.find(a=>a.command.type==="PASS");
    if(!pass)return;
    const gap=battle.attackerPower-battle.defenderPower;
    if(gap<0)return pass;
    const leader=battle.targetInstanceId===self.leader.instanceId;
    const counters=options.filter(a=>a.command.type==="USE_COUNTER" && a.command.counterTargetInstanceId===battle.targetInstanceId)
      .map(action=>({action,value:self.hand.find(c=>c.instanceId===action.command.cardInstanceId)?.counter || 0}))
      .filter(c=>c.value>0).sort((a,b)=>a.value-b.value);
    const lethal=leader && self.lifeCount===0;
    if(!lethal && leader && self.lifeCount>=2 && (self.handCount<=5 || gap>=2000))return pass;
    const single=counters.find(c=>c.value>gap);
    if(single)return single.action;
    if(planned.type==="USE_COUNTER_EVENT")return;
    if(counters.reduce((n,c)=>n+c.value,0)<=gap)return pass;
    if(!lethal && gap>=2000)return pass;
    return counters.at(-1)?.action;
  }
  if(battle)return;
  const field=[self.leader,...self.board];
  const attack=options.filter(a=>a.command.type==="DECLARE_ATTACK").map(action=>{
    const c=action.command;
    const attacker=field.find(x=>x.instanceId===c.attackerInstanceId);
    const target=[opponent.leader,...opponent.board].find(x=>x.instanceId===c.targetInstanceId);
    return {action,attacker,target,gap:attacker.power-target.power,leader:target===opponent.leader};
  });
  const hits=attack.filter(a=>a.gap>=0).sort((a,b)=>Number(b.leader)-Number(a.leader)||a.gap-b.gap);
  // Attack before replacing a ready Character or committing the rest of the DON!!.
  if(hits.length && ["PLAY_CARD","DECLARE_ATTACK","ADVANCE_PHASE"].includes(planned.type)){
    if(planned.type==="DECLARE_ATTACK" && hits.some(a=>a.action.command.attackerInstanceId===planned.attackerInstanceId && a.action.command.targetInstanceId===planned.targetInstanceId))return;
    return hits[0].action;
  }
  if(planned.type==="PLAY_CARD" && planned.position!==undefined){
    const replaced=self.board[planned.position];
    const incoming=self.hand.find(c=>c.instanceId===planned.cardInstanceId);
    if(replaced && incoming && incoming.power<=replaced.power){
      const alternative=options.find(a=>a.command.type==="PLAY_CARD" && a.command.position!==undefined &&
        self.board[a.command.position]?.power+1000<=self.hand.find(c=>c.instanceId===a.command.cardInstanceId)?.power);
      if(alternative)return alternative;
      return options.find(a=>a.command.type==="ADVANCE_PHASE");
    }
  }
  if(planned.type==="DECLARE_ATTACK" && !hits.length){
    const reachable=attack.filter(a=>a.leader && -a.gap<=self.activeDon*1000).sort((a,b)=>b.gap-a.gap);
    if(reachable.length)return options.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===reachable[0].attacker.instanceId);
  }
}
