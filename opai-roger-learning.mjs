const supported=new Set(["DECLARE_ATTACK","ATTACH_DON","DECLARE_BLOCKER","USE_COUNTER","USE_COUNTER_EVENT","PLAY_CARD","ADVANCE_PHASE","PASS","ACTIVATE_EFFECT"]);
export function learningPosition(view,battle){
  if(view.prompt || view.self.leader.cardNumber!=="OP13-003" || view.opponent.leader.cardNumber!=="OP13-003")return;
  const cards=new Map();
  for(const [side,p] of [["self",view.self],["opponent",view.opponent]]){
    for(const [zone,items] of [["leader",[p.leader]],["board",p.board],["hand",p.hand??[]]])
      for(const c of items)cards.set(c.instanceId,[side,zone,c.cardNumber,c.power,c.rested,c.enteredThisTurn??false]);
  }
  function actionKey(cmd){
    if(!supported.has(cmd.type))return;
    const parts=[cmd.type];
    for(const key of Object.keys(cmd).sort()){
      if(key==="type" || cmd[key]===undefined)continue;
      if(key.endsWith("InstanceId")){
        const card=cards.get(cmd[key]);if(!card)return;
        parts.push([key,card]);
      }else parts.push([key,cmd[key]]);
    }
    return JSON.stringify(parts);
  }
  const lifeBand=n=>Math.min(n,3);
  const ready=p=>Math.min(2,p.board.filter(c=>!c.rested).length);
  const guard=p=>p.board.some(c=>!c.rested && /\[Blocker\]/i.test(c.effect??""));
  const context=battle ? [
    lifeBand(view.self.lifeCount),Math.min(2,view.self.activeDon),lifeBand(view.opponent.lifeCount),
    battle.attackerPower-battle.defenderPower,cards.get(battle.targetInstanceId),ready(view.opponent),
    Math.min(3,view.self.handCount)
  ] : [
    lifeBand(view.self.lifeCount),lifeBand(view.opponent.lifeCount),view.self.activeDon,
    Math.min(3,view.self.donDeckCount),ready(view.self),ready(view.opponent),guard(view.opponent),
    view.self.leader.power,view.opponent.leader.power
  ];
  const key=JSON.stringify([view.phase,context]);
  return {key,actionKey};
}
