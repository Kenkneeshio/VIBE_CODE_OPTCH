import {rogerDefense} from "./opai-roger-mirror.mjs";

// These checks grade a particular tactical opportunity. They complement the
// existing counterfactual continuation score, which also prices alternative plans.
export const categories={
  openingCurve:[7,"Opening hand and playable curve"],
  search:[5,"Search hits and hand selection"],
  ramp:[6,"Taking optional DON!! gains"],
  blankRamp:[4,"Avoiding expired ramp"],
  cost:[4,"Paying optional event costs"],
  reserve:[5,"Keeping Counter Events live"],
  counterTarget:[5,"Counter target and power threshold"],
  overcounter:[4,"Avoiding counters after winning the battle"],
  blocker:[4,"Blocker conservation"],
  attack:[5,"Attacks that reach the target"],
  finish:[8,"Converting a verified finishing attack"],
  leader:[6,"Roger's ten-DON!! breakpoint"],
  newgate:[6,"Newgate before Roger's swing"],
  uta:[4,"Discounted Uta deployment"],
  zoro:[4,"Zoro Rush against a rested Character"],
  bullet:[3,"Douglas Bullet's eight-DON!! breakpoint"],
  removal:[4,"Nekomamushi removal window"],
  p107:[4,"P-107 Leader boost condition"],
  spentSearch:[3,"Replacing spent search Characters"],
  rush:[4,"Using a newly deployed Rush attacker"],
  printedSetup:[4,"Named combo enabler before payoff"],
  newgateReveal:[3,"Two 8000-power cards for Newgate's reveal"],
  oden:[4,"Attached DON!! before Oden's ramp"],
  buggy:[3,"Attached DON!! before Buggy's ramp"],
  burst:[4,"Converting Newgate's Double Attack into Leader pressure"],
  partners:[4,"Search for listed combo partners"],
  counterplay:[5,"Pressure on an opposing engine Character"],
};
// Context signals describe optional value. A card can be correct without satisfying them.
export const contextOnly=new Set(["newgateReveal","uta","removal"]);
const totalPoints=Object.entries(categories).reduce((sum,[id,[w]])=>sum+(contextOnly.has(id)?0:w),0);
export const baseWeights=Object.fromEntries(Object.entries(categories).map(([id,[w]])=>[id,contextOnly.has(id)?0:100*w/totalPoints]));
const count=(list,id)=>list.filter(c=>c.cardNumber===id).length;

export function inspectOpportunity(view,command,state,deckProfile){
  const self=view.self,foe=view.opponent,field=[self.leader,...self.board],enemy=[foe.leader,...foe.board];
  const played=self.hand.find(c=>c.instanceId===command.cardInstanceId);
  const offers=view.legalActions.map(a=>a.command);
  const results=[];
  const grade=(id,quality,detail)=>results.push({id,quality,detail});
  if(offers.length<2)return results;
  const battle=state.turn.battle,don=10-self.donDeckCount;
  const roger=self.leader.cardNumber==="OP13-003";
  const attack=command.type==="DECLARE_ATTACK",play=command.type==="PLAY_CARD",pass=command.type==="PASS",end=command.type==="ADVANCE_PHASE";
  const attacker=field.find(c=>c.instanceId===command.attackerInstanceId),target=enemy.find(c=>c.instanceId===command.targetInstanceId);
  const swing=offers.some(c=>c.type==="DECLARE_ATTACK" && c.attackerInstanceId===self.leader.instanceId && c.targetInstanceId===foe.leader.instanceId);
  const legalPlay=id=>offers.some(c=>c.type==="PLAY_CARD" && self.hand.some(h=>h.instanceId===c.cardInstanceId && h.cardNumber===id));
  const readyRush=self.board.filter(c=>c.enteredThisTurn && !c.rested && offers.some(a=>a.type==="DECLARE_ATTACK" && a.attackerInstanceId===c.instanceId &&
    enemy.some(t=>t.instanceId===a.targetInstanceId && t.power<=c.power)));

  if(roger && view.prompt?.effectDescription==="PREGAME_MULLIGAN"){
    const ramp=self.hand.some(c=>["OP13-068","OP17-074","OP13-075","OP13-072"].includes(c.cardNumber));
    const payoff=self.hand.some(c=>["OP16-003","EB04-007","P-107"].includes(c.cardNumber));
    if((ramp && payoff) || self.hand.every(c=>c.cost>=5))
      grade("openingCurve",Number((command.choiceId==="KEEP")===(ramp && payoff)),"Early ramp plus a payoff, or five expensive cards.");
  }
  if(command.type==="ARRANGE_TOP_CARDS" && view.prompt?.maxKeep>0 && view.prompt?.validTargets?.length){
    grade("search",Number(Boolean(command.keptCardInstanceIds?.length || command.keptCardInstanceId)),"A legal search hit could enter hand.");
    const options=view.prompt.cards??[],valid=new Set(view.prompt.validTargets);
    const partners=options.filter(c=>valid.has(c.instanceId) && deckProfile?.partners.has(c.cardId));
    if(partners.length && partners.length===valid.size)
      grade("partners",Number(partners.some(c=>c.instanceId===command.keptCardInstanceId || command.keptCardInstanceIds?.includes(c.instanceId))),"Every available search hit is a listed partner.");
  }
  if(command.type==="PLAYER_CHOICE" && /add up to 1 DON!! card/i.test(view.prompt?.effectDescription??"") && self.donDeckCount && offers.some(c=>c.choiceId==="choose-value:1"))
    grade("ramp",Number(command.choiceId==="choose-value:1"),"A rested DON!! was offered without a further payment.");
  if(play && played?.cardNumber==="OP13-075"){
    const attached=field.some(c=>c.don>0);
    grade("blankRamp",Number(roger && attached && self.donDeckCount>0),"Scrap requires an attached DON!! and remaining DON!! in deck.");
    grade("cost",Number(self.activeDon>=2),"Scrap requires the play cost plus an active DON!! for its Main effect.");
  }
  if(play && played?.cardNumber==="OP13-076")
    grade("cost",Number(self.activeDon>=5 && field.some(c=>c.don>0) && foe.board.length>0),"Divine Departure Main needs payment and a target.");
  if(end && self.lifeCount<=2 && count(self.hand,"OP13-075") && self.activeDon>0)
    grade("reserve",1,"An active DON!! and Scrap remain available for defense.");
  if(play && self.lifeCount<=2 && count(self.hand,"OP13-075") && played?.cost===self.activeDon && played.cardNumber!=="OP13-075" && self.activeDon>0)
    grade("reserve",0,"This play spends the final DON!! backing Scrap. A defensive Character may justify the trade.");
  if(battle && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(command.type)){
    grade("counterTarget",Number(command.counterTargetInstanceId===battle.targetInstanceId),"Counter protects the actual target.");
    grade("overcounter",Number(battle.attackerPower>=battle.defenderPower),"Additional defense was required before paying.");
  }
  if(battle && view.battleStep==="BLOCK_STEP" && battle.attackerPower<battle.defenderPower && offers.some(c=>c.type==="DECLARE_BLOCKER"))
    grade("blocker",Number(pass),"The unblocked attack already misses.");
  if(attack && attacker && target)grade("attack",Number(attacker.power>=target.power),"Declared attack reaches the defender's displayed power.");
  if(roger && foe.leader.cardNumber==="OP13-003" && !battle && !view.prompt && foe.lifeCount===0 && !foe.board.some(c=>!c.rested && /\[Blocker\]/i.test(c.effect??""))){
    const defending=state.players[view.activePlayer==="p1"?1:0];
    const hand=defending.hand.map(c=>deckProfile.catalog[c.cardId]).map(c=>({...c,cardNumber:c.id}));
    const ceiling=rogerDefense(hand,foe.activeDon);
    const lethal=ceiling!==undefined && offers.filter(c=>c.type==="DECLARE_ATTACK" && c.targetInstanceId===foe.leader.instanceId)
      .some(c=>field.some(f=>f.instanceId===c.attackerInstanceId && f.power>=foe.leader.power+ceiling));
    if(lethal && (attack || end))grade("finish",Number(attack && target===foe.leader && attacker.power>=foe.leader.power+ceiling),"Direct Leader swing reaches the known hand's modeled defense ceiling.");
  }
  if(roger && don===9 && self.donDeckCount && attack && attacker===self.leader && ["OP17-074","OP13-068"].some(legalPlay))
    grade("leader",0,"Roger attacks below his ten-DON!! breakpoint with unconditional ramp playable.");
  if(roger && don===9 && play && ["OP17-074","OP13-068"].includes(played?.cardNumber) && swing)
    grade("leader",1,"Develop unconditional ramp before the ready Leader attacks.");
  if(roger && swing && foe.lifeCount>=2 && !count(self.board,"OP16-003") && legalPlay("OP16-003") && (attack && attacker===self.leader || played?.cardNumber==="OP16-003" && play))
    grade("newgate",Number(play),"Enable Double Attack before committing Roger.");
  if(play && played?.cardNumber==="ST23-001")grade("uta",Number(played.cost<=2),"Deploy Uta at its discounted cost.");
  if(command.effectId==="activate_rush_character"){
    const z=self.board.find(c=>c.instanceId===command.cardInstanceId);
    grade("zoro",Number(Boolean(z?.enteredThisTurn && !z.rested && foe.board.some(c=>c.power>=8000) && foe.board.some(c=>c.rested && c.power<=z.power))),"Rush can unlock a reachable rested target for this Zoro.");
  }
  if(attack && attacker?.cardNumber==="OP13-068")grade("bullet",Number(don>=8 || attacker.power>=target.power),"Bullet has its eight-DON!! boost or already reaches its target.");
  if(play && played?.cardNumber==="OP13-071")
    grade("removal",Number(don>=8 && foe.board.some(c=>c.printedPower<=3000)),"The On Play removal condition has a legal-sized target.");
  if(play && played?.cardNumber==="P-107")
    grade("p107",Number(don===10 || foe.donDeckCount===0),"At least one player has ten DON!! to enable the boost.");
  if(play && Number.isInteger(command.position) && self.board.length===5 && self.board.some(c=>c.cardNumber==="OP13-065"))
    grade("spentSearch",Number(state.players[view.activePlayer==="p1"?0:1].characters[command.position]?.cardId==="OP13-065"),"A spent Shanks search body is available as the replacement slot.");
  if(play && played){
    const combo=deckProfile?.printedCombos?.find(c=>c.payoff===played.cardNumber &&
      !c.enablers.includes(self.leader.cardNumber) && c.enablers.some(id=>count(self.board,id) || legalPlay(id)));
    if(combo)grade("printedSetup",Number(combo.enablers.some(id=>count(self.board,id)>0)),"Named printed enabler is in play or could have been played first.");
    if(roger && self.donDeckCount && ["OP13-063","OP13-072"].includes(played.cardNumber))
      grade(played.cardNumber==="OP13-063"?"oden":"buggy",Number(field.some(c=>c.don>0)),"On Play ramp requires DON!! already attached.");
    if(played.cardNumber==="OP16-003" && foe.board.length)
      grade("newgateReveal",Number(self.hand.filter(c=>c.instanceId!==played.instanceId && c.printedPower===8000).length>=2),"Two remaining 8000-power Characters enable Newgate's optional debuff.");
  }
  if(roger && attack && attacker===self.leader && count(self.board,"OP16-003") && foe.lifeCount>=2 && self.leader.power>=foe.leader.power)
    grade("burst",Number(target===foe.leader),"Roger can threaten two Life. A Character attack trades that opportunity for board control.");
  if(readyRush.length && (end || attack && readyRush.includes(attacker)))
    grade("rush",Number(attack),"A fresh attacker can pressure a legal target this turn.");
  if(attack && target?.cardNumber==="OP16-003" && target!==foe.leader && target.rested)
    grade("counterplay",Number(attacker.power>=target.power),"Pressure the rested source of opposing Double Attack.");
  return results;
}
