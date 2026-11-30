
// The exact mirror list contains one Divine Departure. Compare discarding
// each other card with keeping it. Other Counter Events share the DON!! pool.
export function rogerDefense(hand,don){
  if(hand.filter(c=>c.cardNumber==="OP13-076").length>1 || hand.some(c=>c.cost<=don &&
    /\[Counter\]/i.test(c.effect??"") && !["OP13-075","OP13-076"].includes(c.cardNumber)))return undefined;
  function ordinary(cards,budget){
    const symbols=cards.reduce((sum,c)=>sum+(c.counter??0),0);
    const costs=cards.filter(c=>c.cardNumber==="OP13-075").map(c=>c.cost).sort((a,b)=>a-b);
    let power=symbols;
    for(const cost of costs){if(cost>budget)break;budget-=cost;power+=3000;}
    return power;
  }
  let max=ordinary(hand,don);
  const divine=hand.find(c=>c.cardNumber==="OP13-076");
  if(!divine || divine.cost>don)return max;
  for(const sacrifice of hand)if(sacrifice!==divine)
    max=Math.max(max,3000+ordinary(hand.filter(c=>c!==divine && c!==sacrifice),don-divine.cost));
  return max;
}

export function rogerMirrorMove(v,planned,battle,enemyHand,planTurns=false){
  if(v.self.leader.cardNumber!=="OP13-003" || v.opponent.leader.cardNumber!=="OP13-003" || v.prompt)return;
  const {self,opponent,legalActions}=v;
  const result=(action,goalId,goal)=>action && {action,goalId,goal};
  if(planTurns && battle && v.battleStep==="COUNTER_STEP" && battle.targetInstanceId===self.leader.instanceId){
    const gap=battle.attackerPower-battle.defenderPower;
    const reserve=self.hand.find(c=>c.cardNumber==="OP13-075");
    if(gap>=0 && gap<3000 && reserve && (self.lifeCount<=1 || planned.type==="USE_COUNTER")){
      // Use the expiring active DON!! when the Event replaces multiple cards.
      const cheaper=self.hand.some(c=>(c.counter??0)>gap);
      const event=legalActions.find(a=>a.command.type==="USE_COUNTER_EVENT" &&
        a.command.cardInstanceId===reserve.instanceId && (!a.command.counterTargetInstanceId || a.command.counterTargetInstanceId===self.leader.instanceId));
      if(event && !cheaper)return result(event,"roger-reserve-counters","Stop this swing with one Event and retain character counters for later attacks.");
    }
  }
  if(planTurns && !battle){
    const plays=legalActions.filter(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined);
    const play=id=>plays.find(a=>self.hand.some(c=>c.instanceId===a.command.cardInstanceId && c.cardNumber===id));
    const hasNewgate=self.board.some(c=>c.cardNumber==="OP16-003");
    if(!self.leader.rested && opponent.lifeCount>=2 && !hasNewgate && play("OP16-003"))
      return result(play("OP16-003"),"roger-double-attack","Develop Newgate before attacking to threaten two Life this turn.");
    if(self.donDeckCount>2 && self.board.length<5){
      const attached=[self.leader,...self.board].some(c=>c.don>0);
      const ramp=["OP13-067","OP17-074","OP13-068",...(attached?["OP13-072","OP13-063"]:[])].map(play).find(Boolean);
      if(ramp)return result(ramp,"roger-early-ramp","Develop ramp before discretionary DON!! spending to reach the Newgate turn sooner.");
    }
    if(self.lifeCount<=1 && planned.type==="DECLARE_ATTACK" && planned.targetInstanceId!==opponent.leader.instanceId){
      const attacker=[self.leader,...self.board].find(c=>c.instanceId===planned.attackerInstanceId);
      const swings=legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===planned.attackerInstanceId);
      const threat=opponent.board.find(c=>c.cardNumber==="OP16-003" && c.rested && c.power<=attacker.power);
      const target=threat?.instanceId ?? (attacker.power>=opponent.leader.power?opponent.leader.instanceId:null);
      const attack=swings.find(a=>a.command.targetInstanceId===target);
      if(attack)return result(attack,"roger-return-turn","Pressure the source of Double Attack or force Leader defense before the return turn.");
    }
  }
  if(battle && v.battleStep==="COUNTER_STEP" && self.lifeCount===0 && battle.targetInstanceId===self.leader.instanceId){
    const gap=battle.attackerPower-battle.defenderPower;
    const defense=rogerDefense(self.hand,self.activeDon);
    if(gap<0 || defense===undefined || defense<=gap)return;
    // Save the two-card Divine Departure if an ordinary Event covers the swing.
    if(gap<3000){
      const events=legalActions.filter(a=>a.command.type==="USE_COUNTER_EVENT");
      const event=id=>events.find(a=>self.hand.some(c=>c.cardNumber===id && c.instanceId===a.command.cardInstanceId));
      if(planned.type==="PASS" || (planned.type==="USE_COUNTER" && (self.hand.find(c=>c.instanceId===planned.cardInstanceId)?.counter??0)<=gap))
        return result(event("OP13-075")??event("OP13-076"),"roger-save-leader","Pay the available Counter Event to stop lethal damage.");
    }
    return;
  }
  if(battle)return;
  if(enemyHand && opponent.lifeCount===0 && !opponent.board.some(c=>!c.rested && /\[Blocker\]/i.test(c.effect??""))){
    const defense=rogerDefense(enemyHand,opponent.activeDon);
    const swings=legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===opponent.leader.instanceId);
    const options=swings.map(a=>{
      const card=[self.leader,...self.board].find(c=>c.instanceId===a.command.attackerInstanceId);
      const spend=Math.max(0,Math.ceil((opponent.leader.power+defense-card.power)/1000));
      const action=spend?legalActions.find(x=>x.command.type==="ATTACH_DON" && x.command.targetInstanceId===card.instanceId):a;
      return {action,spend};
    }).filter(o=>o.action && o.spend<=self.activeDon).sort((a,b)=>a.spend-b.spend);
    if(defense!==undefined && options.length)return result(options[0].action,"roger-count-finish","Reach the exact mirror hand's Counter ceiling, including Event payments and discard costs.");
  }
  if(self.activeDon>=7 && opponent.lifeCount>0 && !["DECLARE_BLOCKER","USE_COUNTER"].includes(planned.type)){
    const attacks=legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===self.leader.instanceId &&
      a.command.targetInstanceId===opponent.leader.instanceId);
    if(attacks.length){
      const buffs=legalActions.filter(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined)
        .map(action=>({action,card:self.hand.find(c=>c.instanceId===action.command.cardInstanceId)}))
        .filter(({card})=>card.cardNumber==="EB04-007" || (card.cardNumber==="P-107" && (!self.donDeckCount || !opponent.donDeckCount)) ||
          (card.cardNumber==="OP16-003" && opponent.lifeCount>=2))
        .sort((a,b)=>{
          const score=c=>(c.cardNumber==="OP16-003" && opponent.lifeCount>=2 && self.lifeCount>=2?4:0)+
            (c.cardNumber==="P-107"?2:0)+(c.cardNumber==="EB04-007"?1:0);
          return score(b.card)-score(a.card);
        });
      if(buffs.length)return result(buffs[0].action,"roger-buff-before-swing","Develop the power boost before attacking with Roger. Price the next turn's Leader defense separately from Double Attack.");
    }
  }
  if(planned.type!=="ADVANCE_PHASE" || self.donDeckCount===0)return;
  const attached=[self.leader,...self.board].some(c=>c.don>0);
  const roles={"OP13-072":attached?3:0,"OP13-068":3,"OP13-067":5,"OP17-074":5,"OP13-063":attached?4:0};
  const hand=new Map(self.hand.map(c=>[c.instanceId,c]));
  const guard=self.hand.some(c=>c.cardNumber==="OP13-075") && self.lifeCount<=2;
  const options=legalActions.filter(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined)
    .map(action=>({action,card:hand.get(action.command.cardInstanceId)})).filter(o=>roles[o.card.cardNumber])
    .map(o=>({...o,score:roles[o.card.cardNumber]+(self.donDeckCount<=2?2:0)-(guard && o.card.cost===self.activeDon?4:0)}))
    .sort((a,b)=>b.score-a.score || a.card.cost-b.card.cost);
  if(options[0]?.score>=3)return result(options[0].action,"roger-ramp","Develop a mirror ramp Character toward ten DON!! while pricing the defensive DON!! reserve.");
}
export function rogerResourceMove(v,planned,battle){
  const {self,opponent,legalActions}=v;
  const pick=(action,goalId,goal)=>action && {action,goalId,goal};
  const find=type=>legalActions.find(a=>a.command.type===type);
  if(v.prompt){
    const effect=v.prompt.effectDescription??"";
    if(self.donDeckCount>0 && /add up to 1 DON!! card/i.test(effect) && /from your DON!! deck/i.test(effect))
      return pick(legalActions.find(a=>a.command.choiceId==="choose-value:1"),"roger-accept-ramp","Resolve the offered rested DON!! gain.");
    return;
  }
  if(battle){
    if(v.battleStep==="BLOCK_STEP" && battle.attackerPower<battle.defenderPower)
      return pick(find("PASS"),"roger-keep-blocker","The attack already misses. Keep the Blocker active.");
    const gap=battle.attackerPower-battle.defenderPower;
    if(v.battleStep==="COUNTER_STEP" && battle.targetInstanceId===self.leader.instanceId && gap>=0 && gap<3000 &&
       self.lifeCount<=3 && !self.hand.some(c=>c.counter>gap)){
      const event=legalActions.find(a=>a.command.type==="USE_COUNTER_EVENT" && a.command.counterTargetInstanceId===self.leader.instanceId &&
        self.hand.some(c=>c.instanceId===a.command.cardInstanceId && c.cardNumber==="OP13-075"));
      return pick(event,"roger-counter-efficiency","Spend one Counter Event to defend without combining multiple cards.");
    }
    return;
  }
  const play=id=>legalActions.find(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined &&
    self.hand.some(c=>c.instanceId===a.command.cardInstanceId && c.cardNumber===id));
  const scrap=play("OP13-075");
  const attached=[self.leader,...self.board].some(c=>c.don>0);
  if(scrap && planned.cardInstanceId===scrap.command.cardInstanceId && planned.type==="PLAY_CARD" &&
     (!attached || self.activeDon<2 || !self.donDeckCount)){
    // Only end if all other available plays or attacks lack immediate value.
    const productive=legalActions.some(a=>a.command.type==="PLAY_CARD" && a.command.cardInstanceId!==planned.cardInstanceId && self.activeDon>1 ||
      a.command.type==="DECLARE_ATTACK" && [self.leader,...self.board].some(c=>c.instanceId===a.command.attackerInstanceId && c.power>=opponent.leader.power));
    if(!productive)return pick(find("ADVANCE_PHASE"),"roger-hold-scrap","Keep Scrap and an active DON!! for the Counter step.");
  }
  if(scrap && attached && self.activeDon===2 && self.donDeckCount>2 && !self.board.length)
    return pick(scrap,"roger-scrap-ramp","Use both available DON!! to accelerate development before attacking.");
  if(attached && self.donDeckCount>2 && self.board.length<5 && play("OP13-063") && planned.type==="PLAY_CARD" &&
     self.hand.some(c=>c.instanceId===planned.cardInstanceId && c.cardNumber==="OP13-068"))
    return pick(play("OP13-063"),"roger-ramp-blocker","Choose the ramp Character that also provides a Blocker.");
  if(planned.type==="DECLARE_ATTACK" && opponent.lifeCount>=2 && self.board.some(c=>c.cardNumber==="OP16-003") &&
     self.leader.power>=opponent.leader.power){
    const attack=legalActions.find(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===self.leader.instanceId &&
      a.command.targetInstanceId===opponent.leader.instanceId);
    return pick(attack,"roger-pressure-first","Threaten two Life with Roger before committing another attacker.");
  }
}
export function rogerTempoMove(v,planned,battle){
  const {self,opponent,legalActions}=v;
  const field=[self.leader,...self.board],enemy=[opponent.leader,...opponent.board];
  const choose=(action,goal)=>action && {action,goalId:"roger-tempo",goal};
  const first=type=>legalActions.find(a=>a.command.type===type);
  const copies=id=>self.hand.filter(c=>c.cardNumber===id).length;
  if(v.prompt){
    if(v.prompt.effectDescription==="PREGAME_MULLIGAN" && copies("OP13-075") && copies("OP13-063") && copies("OP16-003"))
      return choose(legalActions.find(a=>a.command.choiceId==="KEEP"),"Keep the Scrap to Oden ramp curve with Newgate as payoff.");
    return;
  }
  if(battle){
    const leader=battle.targetInstanceId===self.leader.instanceId,gap=battle.attackerPower-battle.defenderPower;
    if(v.battleStep==="BLOCK_STEP" && leader && gap>=0 && gap<=1000){
      if(self.lifeCount>=4)return choose(first("PASS"),"Keep the Blocker for a larger attack while Life is healthy.");
      if(self.lifeCount===3 && opponent.activeDon<=1)
        return choose(first("DECLARE_BLOCKER"),"Trade the Blocker to preserve Life and hand.");
    }
    if(v.battleStep!=="COUNTER_STEP" || gap<0 || self.lifeCount<2)return;
    const target=field.find(c=>c.instanceId===battle.targetInstanceId);
    if(!leader && !["EB04-007","OP16-003"].includes(target?.cardNumber))return;
    if(leader && (self.hand.length<4 || self.lifeCount>=5 || (self.lifeCount>=4 && !opponent.board.length)))return;
    const counters=legalActions.filter(a=>a.command.type==="USE_COUNTER" && a.command.counterTargetInstanceId===battle.targetInstanceId)
      .map(action=>({action,card:self.hand.find(c=>c.instanceId===action.command.cardInstanceId)})).filter(o=>o.card?.counter>0);
    function value(c){return c.counter*10 - copies(c.cardNumber)*10 + (c.cardNumber==="OP13-063"?5:0);}
    const sufficient=counters.filter(o=>o.card.counter>gap).sort((a,b)=>value(a.card)-value(b.card));
    if(sufficient.length)return choose(sufficient[0].action,"Win the battle with one counter, spending duplicates before useful singletons.");
    if(!leader && self.hand.length===2 && self.hand.every(c=>c.counter>0) && self.hand.reduce((s,c)=>s+c.counter,0)>gap)
      return choose(counters[0]?.action,"Use the two-card defense to preserve a high-power attacker.");
    return;
  }
  const attacks=legalActions.filter(a=>a.command.type==="DECLARE_ATTACK");
  const canHit=a=>field.find(c=>c.instanceId===a.command.attackerInstanceId)?.power>=enemy.find(c=>c.instanceId===a.command.targetInstanceId)?.power;
  const hits=attacks.filter(canHit);
  const mainCard=self.hand.find(c=>c.instanceId===planned.cardInstanceId);
  const deadEvent=planned.type==="PLAY_CARD" && mainCard?.cardNumber==="OP13-076" && self.activeDon<5;
  const rush=legalActions.filter(a=>a.command.effectId==="activate_rush_character");
  const rushTarget=opponent.board.some(c=>c.rested && c.power<=9000) && opponent.board.some(c=>c.power>=8000);
  if(rushTarget && planned.type==="PLAY_CARD" && mainCard?.cardNumber==="P-107" && !self.leader.rested &&
     self.board.some(c=>c.cardNumber==="OP16-003") && self.board.length<5){
    const zoro=legalActions.find(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined &&
      self.hand.some(c=>c.instanceId===a.command.cardInstanceId && c.cardNumber==="EB04-007"));
    if(zoro)return choose(zoro,"Boost the Leader and pressure a rested Character with Zoro this turn.");
  }
  const fresh=self.board.find(c=>c.cardNumber==="EB04-007" && c.enteredThisTurn && !c.rested);
  const freshSwing=fresh && hits.find(a=>a.command.attackerInstanceId===fresh.instanceId && a.command.targetInstanceId!==opponent.leader.instanceId);
  if(freshSwing)return choose(freshSwing,"Use Rush against a rested Character before it can refresh.");
  const unlock=fresh && rush.find(a=>a.command.cardInstanceId===fresh.instanceId);
  if(unlock && rushTarget)return choose(unlock,"Grant Rush to the newly played Zoro with a reachable rested target.");
  const ineffectiveRush=planned.effectId==="activate_rush_character" && (!fresh || !rushTarget || !unlock);
  if(deadEvent || ineffectiveRush || (planned.type==="DECLARE_ATTACK" && !hits.length && !self.activeDon)){
    const swing=hits.find(a=>a.command.targetInstanceId===opponent.leader.instanceId) ?? hits[0];
    if(swing)return choose(swing,"Use an attack that reaches its target instead of spending a dead effect.");
    if(!legalActions.some(a=>a.command.type==="PLAY_CARD" && self.hand.some(c=>c.instanceId===a.command.cardInstanceId && c.cardNumber!=="OP13-076" && c.cardNumber!=="OP13-075")))
      return choose(first("ADVANCE_PHASE"),"Retain the hand when no productive play or attack remains.");
  }
  if(planned.type==="DECLARE_ATTACK" && planned.attackerInstanceId!==self.leader.instanceId && opponent.lifeCount>=3){
    const take=hits.find(a=>a.command.attackerInstanceId===planned.attackerInstanceId &&
      opponent.board.some(c=>c.instanceId===a.command.targetInstanceId && c.cardNumber==="OP13-068" && c.rested));
    return choose(take,"Threaten the rested ramp attacker while the opposing Leader is healthy.");
  }
}
