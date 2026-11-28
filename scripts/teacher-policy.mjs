// Keep instance IDs out of learned features. Matchups can share examples across shuffles.
export function features(v,a){
  const c=a.command;
  const visible=[...v.self.hand,v.self.leader,...v.self.board,v.opponent.leader,...v.opponent.board];
  const card=id=>visible.find(x=>x.instanceId===id)?.cardNumber || "";
  return [c.type,c.choiceId || c.effectId || "",card(c.cardInstanceId || c.attackerInstanceId),
    card(c.targetInstanceId || c.counterTargetInstanceId),a.summary];
}

export function policyContext(view){
  return [view.self.leader.cardNumber,view.phase,Math.min(view.self.lifeCount,3)];
}

// Back off to the existing bot for unfamiliar decisions or weak evidence.
export function candidateStep(match, view, counts, ranker){
  const context=policyContext(view);
  const choices=view.legalActions.map(action=>{
    const row=counts[JSON.stringify([context,JSON.stringify(features(view,action))])];
    return {action,score:row && row.chosen>=2 ? row.chosen/row.offered : 0};
  }).sort((a,b)=>b.score-a.score);
  if(choices[0]?.score>=0.6 && choices[0].score>(choices[1]?.score || 0)){
    try{return match.act(view.revision,choices[0].action.actionId);}
    catch { /* State-dependent engine validation still governs the decision. */ }
  }
  return match.bot(true,ranker);
}
