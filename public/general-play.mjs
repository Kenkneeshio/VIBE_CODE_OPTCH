// A tie still hits. A sufficient single card preserves the rest of the hand.
export function economicalCounter(options,gap,value,keep=()=>0){
  if(gap<0)return;
  return options.filter(o=>value(o)>gap).sort((a,b)=>value(a)-value(b)||keep(a)-keep(b))[0];
}

export function describeDeck(list,catalog,profile){
  if(!list)return;
  const entries=Object.entries(list.cards);
  const copies=predicate=>entries.reduce((sum,[id,n])=>sum+(predicate(catalog[id],id)?n:0),0);
  const early=copies(c=>c?.kind==="CHARACTER" && c.cost<=3);
  const guards=copies(c=>(c?.counter??0)>=2000);
  const top=copies(c=>c?.kind==="CHARACTER" && c.cost>=7);
  const blockers=copies((c,id)=>profile.blockers.has(id));
  const rush=copies(c=>/\[Rush\]/i.test(c?.effect??""));
  const search=copies(c=>/look at .*cards? from the top/i.test(c?.effect??""));
  const koPayoffs=copies((c,id)=>profile.punishKO.has(id));
  return {leader:list.leader,early,guards,top,blockers,koPayoffs,rush,search,
    strengths:[early+" Characters costing 3 or less",guards+" cards with 2000+ printed counter",blockers+" printed Blockers",...(rush?[rush+" printed Rush cards"]:[]),...(search?[search+" top-deck search cards"]:[])],
    weaknesses:[top+" Characters costing 7 or more need setup",...(guards<=4?["Few printed 2000 counters make repeated medium attacks expensive to defend."]:[]),...(blockers===0?["Leader defense relies on Life, counters or card effects."]:[])],
    counterplay:[...(rush?["Budget defense for a possible attacker from hand."]:[]),...(blockers?["Expect Blockers when allocating DON!! to a final swing."]:["Pressure Life while no effect grants Blocker."]),...(koPayoffs?["Check On K.O. effects before attacking rested Characters."]:[])],
    goals:profile.goals.map(g=>g.objective),combos:[...profile.printedCombos,...profile.traitCombos].map(({payoff,enablers,onPlay,leaderOnly})=>({payoff,enablers,onPlay,leaderOnly,payoffName:catalog[payoff]?.name,enablerName:catalog[enablers[0]]?.name}))};
}

// Only compare alternatives that perform the same tactical job, or a prerequisite
// that can be paid alongside the planned play. All identities come from this seat's view.
export function generalDecision(view,battle,planned,profile,opposingProfile){
  const {self,opponent,legalActions}=view;
  if(view.prompt || !planned)return;
  const same=c=>c.type===planned.type;
  const answer=(id,action,goal)=>action && {goalId:id,action,goal};
  const hand=id=>self.hand.find(c=>c.instanceId===id);
  if(battle && view.battleStep==="COUNTER_STEP" && planned.type==="USE_COUNTER" &&
     planned.counterTargetInstanceId===battle.targetInstanceId){
    const gap=battle.attackerPower-battle.defenderPower;
    if(gap<0)return answer("avoid-excess-counter",legalActions.find(a=>a.command.type==="PASS"),"Defense already exceeds the attack. Keep the counter for a later battle.");
    const options=legalActions.filter(a=>same(a.command) && a.command.counterTargetInstanceId===battle.targetInstanceId);
    const power=a=>hand(a.command.cardInstanceId)?.counter??0;
    const keep=a=>{
      const c=hand(a.command.cardInstanceId);
      return Number(profile?.partners.has(c?.cardNumber)??false)*3+Number(self.hand.filter(h=>h.cardNumber===c.cardNumber).length===1);
    };
    return answer("economical-counter",economicalCounter(options,gap,power,keep),"Defend with the smallest sufficient single counter, retaining a combo partner when equivalent counters are available.");
  }
  if(battle && view.battleStep==="BLOCK_STEP" && planned.type==="DECLARE_BLOCKER" && battle.attackerPower<battle.defenderPower)
    return answer("save-blocker",legalActions.find(a=>a.command.type==="PASS"),"The attack already misses. Save the Blocker for the next attack.");
  if(battle)return;
  if(planned.type==="PLAY_CARD" && self.board.length<=3){
    const payoff=hand(planned.cardInstanceId);
    if(!payoff || !/\[On Play\]/i.test(payoff.effect??""))return;
    for(const combo of [...(profile?.printedCombos??[]),...(profile?.traitCombos??[])]){
      if(!combo.onPlay || combo.leaderOnly || combo.payoff!==payoff.cardNumber || combo.enablers.some(id=>self.leader.cardNumber===id || self.board.some(c=>c.cardNumber===id)))continue;
      const play=legalActions.find(a=>{
        if(a.command.type!=="PLAY_CARD" || a.command.position!==undefined)return false;
        const enabler=hand(a.command.cardInstanceId);
        return enabler && enabler.instanceId!==payoff.instanceId && combo.enablers.includes(enabler.cardNumber) &&
          profile.characterIds?.has(enabler.cardNumber) && enabler.cost+payoff.cost<=self.activeDon;
      });
      if(play)return answer("sequence-named-combo",play,"Play the named Character while enough DON!! and field space remain for the payoff.");
    }
  }
  if(planned.type==="DECLARE_ATTACK"){
    const attacker=[self.leader,...self.board].find(c=>c.instanceId===planned.attackerInstanceId);
    const enemy=[opponent.leader,...opponent.board];
    const target=enemy.find(c=>c.instanceId===planned.targetInstanceId);
    if(!attacker || !target || attacker.power>=target.power || /\[When Attacking\]|\[On Attack\]/i.test(attacker.effect??""))return;
    const candidates=legalActions.filter(a=>same(a.command) && a.command.attackerInstanceId===attacker.instanceId &&
      enemy.some(c=>c.instanceId===a.command.targetInstanceId && c.power<=attacker.power &&
        (c===opponent.leader || !/\[On K\.O\.\]/i.test(c.effect??""))));
    const alternateTarget=a=>enemy.find(c=>c.instanceId===a.command.targetInstanceId);
    const priority=a=>{
      const c=alternateTarget(a);
      if(c===opponent.leader)return opponent.lifeCount<=1?4:1;
      return opposingProfile?.partners.has(c.cardNumber) || opposingProfile?.blockers.has(c.cardNumber)?2:0;
    };
    const alternative=candidates.sort((a,b)=>priority(b)-priority(a))[0];
    return answer("reachable-target",alternative,"Aim the same attack at a reachable target without handing the opponent a printed K.O. trigger.");
  }
}
export function reviewGeneralPlay(view,battle,command,profile){
  if(view.legalActions.length<2)return [];
  const checks=[];
  const add=(category,met)=>checks.push({category,met});
  const {self,opponent}=view;
  const field=[self.leader,...self.board],enemy=[opponent.leader,...opponent.board];
  if(command.type==="DECLARE_ATTACK"){
    const a=field.find(c=>c.instanceId===command.attackerInstanceId),t=enemy.find(c=>c.instanceId===command.targetInstanceId);
    if(a && t && !/\[When Attacking\]/i.test(a.effect??""))add("Attack reaches target",a.power>=t.power);
    if(t && t!==opponent.leader && /\[On K\.O\.\]/i.test(t.effect??""))
      add("K.O. trigger exposure",false);
  }
  if(battle && view.battleStep==="BLOCK_STEP" && battle.attackerPower<battle.defenderPower &&
    view.legalActions.some(a=>a.command.type==="DECLARE_BLOCKER"))add("Blocker conservation",command.type==="PASS");
  if(battle && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(command.type)){
    add("Counter timing",battle.attackerPower>=battle.defenderPower);
    add("Counter protects target",command.counterTargetInstanceId===battle.targetInstanceId);
    if(command.type==="USE_COUNTER"){
      const gap=battle.attackerPower-battle.defenderPower,spent=self.hand.find(c=>c.instanceId===command.cardInstanceId);
      const possible=view.legalActions.filter(a=>a.command.type==="USE_COUNTER" && a.command.counterTargetInstanceId===battle.targetInstanceId);
      const cost=a=>self.hand.find(c=>c.instanceId===a.command.cardInstanceId)?.counter??0;
      const minimum=economicalCounter(possible,gap,cost);
      if(minimum && spent)add("Single-card counter efficiency",spent.counter===cost(minimum));
    }
  }
  if(command.type==="PLAY_CARD"){
    const c=self.hand.find(c=>c.instanceId===command.cardInstanceId);
    const combos=[...(profile?.printedCombos??[]),...(profile?.traitCombos??[])].filter(rule=>rule.payoff===c?.cardNumber);
    for(const rule of combos){
      if(!rule.onPlay || rule.leaderOnly || rule.enablers.includes(self.leader.cardNumber))continue;
      add(rule.trait?"Trait combo setup":"Named combo setup",self.board.some(x=>rule.enablers.includes(x.cardNumber)));
      break;
    }
  }
  if(command.type==="ATTACH_DON"){
    const recipient=field.find(c=>c.instanceId===command.targetInstanceId);
    if(recipient && !/DON!!/i.test(recipient.effect??""))
      add("DON!! on a ready attacker",!recipient.rested && view.legalActions.some(a=>a.command.attackerInstanceId===recipient.instanceId));
  }
  if(command.type==="ADVANCE_PHASE" && self.activeDon>0 &&
     self.hand.some(c=>/\[Counter\]/i.test(c.effect??"") && c.cost>0))
    add("Counter Event reserve",self.hand.some(c=>/\[Counter\]/i.test(c.effect??"") && c.cost>0 && c.cost<=self.activeDon));
  if(command.type==="ADVANCE_PHASE"){
    const canRush=self.board.some(c=>c.enteredThisTurn && view.legalActions.some(a=>a.command.type==="DECLARE_ATTACK" &&
      a.command.attackerInstanceId===c.instanceId && enemy.some(t=>t.instanceId===a.command.targetInstanceId && t.power<=c.power)));
    if(canRush)add("Unused Rush attack",false);
  }
  return checks;
}
