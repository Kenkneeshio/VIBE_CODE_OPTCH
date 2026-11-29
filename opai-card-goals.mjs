import {openingDecision} from "./opai-opening.mjs";
import {readFileSync} from "node:fs";
const metadata=JSON.parse(readFileSync(new URL("./data/opai-card-strategy.json",import.meta.url)));
const goals=new Map(metadata.goals.map(g=>[g.id,g]));
const info=c=>metadata.cards[c.cardNumber];
const has=(c,goal)=>info(c)?.goals.includes(goal);
const trait=(c,t)=>info(c)?.traits?.includes(t);
const role=(c,r)=>info(c)?.roles.includes(r);
export function cardGoalMove(view,planned,plannedWaterSeven=false){
  if(view.prompt || view.battleStep)return;
  const {self,opponent,legalActions}=view,leader=self.leader;
  if(!["PLAY_CARD","ADVANCE_PHASE","DECLARE_ATTACK","ATTACH_DON","ACTIVATE_EFFECT"].includes(planned.type))return;
  const find=(type,predicate)=>legalActions.find(a=>a.command.type===type && predicate(a.command));
  const activate=card=>card && find("ACTIVATE_EFFECT",c=>c.cardInstanceId===card.instanceId);
  const attach=card=>find("ATTACH_DON",c=>c.targetInstanceId===card.instanceId);
  const play=card=>card && find("PLAY_CARD",c=>c.cardInstanceId===card.instanceId && c.position===undefined);
  const swing=(card,target)=>find("DECLARE_ATTACK",c=>c.attackerInstanceId===card.instanceId && c.targetInstanceId===target.instanceId);
  const choice=(id,action)=>action && {action,goal:goals.get(id).objective,goalId:id};
  // Leave a potentially lethal Leader attack to the combat policy.
  if(opponent.lifeCount===0 && planned.type==="DECLARE_ATTACK" && planned.targetInstanceId===opponent.leader.instanceId)return;
  if(planned.type==="DECLARE_ATTACK" && planned.targetInstanceId!==opponent.leader.instanceId){
    const target=opponent.board.find(c=>c.instanceId===planned.targetInstanceId);
    const attacker=[leader,...self.board].find(c=>c.instanceId===planned.attackerInstanceId);
    if(target && attacker && attacker.power>=opponent.leader.power){
      const id=target.cardNumber==="OP18-103"?"cp-life":
        has(opponent.leader,"hancock-ko") && opponent.leader.don>=1 && target.printedPower>=5000 &&
        (trait(target,"Amazon Lily")||trait(target,"Kuja Pirates"))?"hancock-ko":null;
      if(id && swing(attacker,opponent.leader))return choice(id,swing(attacker,opponent.leader));
    }
  }
  const goal=info(leader)?.goals[0];
  const params=goals.get(goal)?.parameters || {};
  const leaderAttack=swing(leader,opponent.leader);
  if(!plannedWaterSeven && goal==="water-seven-restand" && leaderAttack && leader.don<params.attachedDon && self.activeDon>=params.attachedDon-leader.don)
    return choice(goal,attach(leader));
  if(goal==="bounce-restand" && leaderAttack){
    const eligible=self.board.filter(c=>c.power<=params.readyMaxPower && c.power>=opponent.leader.power &&
      self.board.some(other=>other.instanceId!==c.instanceId && other.cost>=params.returnMinCost));
    const ready=eligible.find(c=>swing(c,opponent.leader));
    if(eligible.some(c=>c.rested) || ready){
      if(leader.don<params.attachedDon && attach(leader))return choice(goal,attach(leader));
      if(leader.don>=params.attachedDon && planned.attackerInstanceId===leader.instanceId && ready)
        return choice(goal,swing(ready,opponent.leader));
    }
  }
  if((goal==="hancock-ko" || goal==="nami-defense") && leader.don<params.attachedDon &&
    (planned.type==="ADVANCE_PHASE" || planned.type==="ATTACH_DON") && self.handCount &&
    (goal==="nami-defense" || self.board.some(c=>c.printedPower>=5000 && (trait(c,"Kuja Pirates")||trait(c,"Amazon Lily")))))
    return choice(goal,attach(leader));
  if(goal==="sunny-restand" && self.stage?.cardNumber==="OP18-075" && self.activeDon+self.restedDon>=params.returnDon &&
    self.board.some(c=>c.rested && c.power<=params.readyMaxPower && c.power>=opponent.leader.power && trait(c,params.readyTrait)) && activate(self.stage))return choice(goal,activate(self.stage));
  if(goal==="yamato-double" && opponent.lifeCount<=params.maxEnemyLife && self.restedDon>0 && self.board.some(c=>!c.rested && swing(c,opponent.leader)) && activate(leader))return choice(goal,activate(leader));
  if(goal==="egghead-engine" && self.hand.some(c=>trait(c,params.eligibleTrait) && c.cost<=params.maxCost) && activate(leader))return choice(goal,activate(leader));
  if(goal==="sanji-events" && self.hand.some(c=>info(c)?.kind==="EVENT" && trait(c,params.eventTrait) && c.printedCost<=params.freeEventMaxCost) && activate(leader))return choice(goal,activate(leader));
  if(!["ADVANCE_PHASE","PLAY_CARD"].includes(planned.type))return;
  for(const c of self.hand){
    const move=play(c);if(!move)continue;
    if(has(c,"borsalino-heal") && self.lifeCount<=goals.get("borsalino-heal").parameters.maxOwnLife)return choice("borsalino-heal",move);
    if(has(c,"pudding-trigger") && self.handCount<=4 && self.hand.some(x=>x!==c && role(x,"Trigger") && x.counter<2000))return choice("pudding-trigger",move);
    if(goal==="vivi-koza" && c.cardNumber==="OP18-006" && leader.name==="Nefeltari Vivi")return choice(goal,move);
    if(goal==="cp-life" && c.cardNumber==="OP18-113" && opponent.lifeCount>0)return choice(goal,move);
    if(goal==="sanji-events" && c.cardNumber==="EB05-023" && self.hand.filter(x=>info(x)?.kind==="EVENT").length>=2)return choice(goal,move);
  }
}

export const planOpening=(view,catalog)=>openingDecision(view,catalog,metadata.goals);

export const leaderPartners=id=>metadata.goals.filter(g=>g.leader===id).flatMap(g=>g.partners);
export function waterSevenLine(view,used){
  const {self,opponent,legalActions}=view,leader=self.leader;
  if(leader.cardNumber!=="OP18-022" || used || view.prompt || view.battleStep)return;
  const target=opponent.leader;
  const swing=legalActions.find(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===leader.instanceId &&
    a.command.targetInstanceId===target.instanceId);
  const attach=legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===leader.instanceId);
  const cost=Math.max(0,3-leader.don),power=leader.power+1000*cost;
  if(!swing || cost>self.activeDon || power<target.power || (cost && !attach))return;
  const recovery=self.board.some(c=>["OP18-036","OP18-118"].includes(c.cardNumber) && !c.statuses?.some(s=>s.effects?.includes("NEGATE_EFFECTS")));
  if(!recovery && opponent.lifeCount>2 && self.lifeCount<=1)return;
  return {action:cost?attach:swing,goalId:"water-seven-restand",goal:
    "Fund two "+power+" Leader attacks. "+(recovery?"An end-of-turn ready effect is on the board.":"The Leader skips its next Refresh if it uses the restand.")};
}
