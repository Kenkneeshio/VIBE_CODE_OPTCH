import {splitCounterPressure} from "./opai-counter-count.mjs";
import {readFileSync} from "node:fs";
import {battleCounterBoost} from "./opai-survival.mjs";
const metadata=JSON.parse(readFileSync(new URL("./data/opai-card-strategy.json",import.meta.url)));
const cache=new Map();

// Compile once per distinct list. Only reachable partners become priorities.
export function profileFor(list,catalog){
  if(!list)return;
  const entries=Object.entries(list.cards).sort(([a],[b])=>a.localeCompare(b));
  const key=JSON.stringify([list.leader,entries]);
  if(cache.has(key))return cache.get(key);
  const goals=metadata.goals.filter(g=>g.leader===list.leader || (!g.leader && g.partners.some(id=>list.cards[id])));
  const partners=new Set(goals.flatMap(g=>g.partners).filter(id=>list.cards[id]));
  const names=new Map();
  for(const id of [list.leader,...entries.map(([id])=>id)]){
    const name=catalog[id]?.name;
    if(name){const ids=names.get(name)??[];ids.push(id);names.set(name,ids);}
  }
  const onPlayCondition=(text,index)=>Array.from(text.slice(0,index).matchAll(/\[(On Play|When Attacking|Activate: Main|On K\.O\.|End of Your Turn|End of Your Opponent's Turn|On Block|Trigger|Counter|Main)\]/gi)).at(-1)?.[1].toLowerCase()==="on play";
  const printedCombos=[];
  for(const [id] of entries){
    const text=catalog[id]?.effect??"";
    for(const match of text.matchAll(/(?:if you have|if your Leader is) \[([^\]]+)\]/gi)){
      const enablers=names.get(match[1]);
      if(enablers){printedCombos.push({payoff:id,enablers,onPlay:onPlayCondition(text,match.index),leaderOnly:/if your Leader is/i.test(match[0])});partners.add(id);for(const e of enablers)if(e!==list.leader)partners.add(e);}
    }
  }
  const blockers=new Set(entries.filter(([id])=>/^\[Blocker\]/i.test(catalog[id]?.effect??"")).map(([id])=>id));
  const punishKO=new Set(entries.filter(([id])=>/\[On K\.O\.\]/i.test(catalog[id]?.effect??"")).map(([id])=>id));
  const traitCombos=[];
  for(const [payoff] of entries){
    // Only unconditional trait membership: cost, power and name qualifiers need their own evaluator.
    for(const m of (catalog[payoff]?.effect??"").matchAll(/if you have an? \{([^}]+)\} type Character,/gi)){
      const enablers=entries.filter(([id])=>id!==payoff && catalog[id]?.kind==="CHARACTER" &&
        String(catalog[id].traits??"").split("/").includes(m[1])).map(([id])=>id);
      if(enablers.length)traitCombos.push({payoff,enablers,onPlay:onPlayCondition(catalog[payoff].effect,m.index),trait:m[1]});
    }
  }
  const characterIds=new Set(entries.filter(([id])=>catalog[id]?.kind==="CHARACTER").map(([id])=>id));
  const profile={leader:list.leader,traitCombos,characterIds,printedCombos,punishKO,goals:goals.map(g=>({objective:g.objective,partners:g.partners.filter(id=>partners.has(id))})),partners,blockers};
  if(cache.size>=256)cache.delete(cache.keys().next().value);
  cache.set(key,profile);return profile;
}

// Symbol Counters are free. Counter Events share the defending player's active DON!!.
export function handDefense(hand,don,schemaFor){
  let symbols=0,unknownEvent=false;
  const events=Array(don+1).fill(0);
  for(const c of hand){
    symbols+=Math.max(0,c.counter??0);
    if(!/\[Counter\]/i.test(c.effect??"") || c.cost>don)continue;
    const boost=battleCounterBoost(schemaFor(c.cardNumber));
    if(!boost){unknownEvent=true;continue;}
    for(let budget=don;budget>=c.cost;budget--)events[budget]=Math.max(events[budget],events[budget-c.cost]+boost);
  }
  return {power:symbols+events[don],unknownEvent};
}
export function openHandMove(v,planned,hand,profiles,schemaFor){
  const [own,enemy]=profiles;
  if(v.prompt?.promptType==="ARRANGE_TOP_CARDS" && own && planned.type==="ARRANGE_TOP_CARDS"){
    const shown=new Map(v.prompt.cards.map(c=>[c.instanceId,c.cardId]));
    const held=new Set([...v.self.hand,...v.self.board,...(v.self.stage?[v.self.stage]:[])].map(c=>c.cardNumber));
    const score=cmd=>new Set((cmd.keptCardInstanceIds??[]).map(id=>shown.get(id)).filter(id=>own.partners.has(id)&&!held.has(id))).size;
    const options=v.legalActions.filter(a=>a.command.destination===planned.destination && a.command.keptCardInstanceIds?.length===(planned.keptCardInstanceIds??[]).length);
    const best=options.reduce((a,b)=>score(b.command)>score(a.command)?b:a,{command:planned});
    if(score(best.command)>score(planned))return {action:best,goalId:"find-deck-partner",goal:"Keep a missing partner for the deck's active combo."};
  }
  if(!v.prompt && !v.battleStep && planned.type==="DECLARE_ATTACK" && enemy){
    const target=v.opponent.board.find(c=>c.instanceId===planned.targetInstanceId);
    if(target && enemy.punishKO.has(target.cardNumber)){
      const unit=[v.self.leader,...v.self.board].find(c=>c.instanceId===planned.attackerInstanceId);
      const alt=v.legalActions.find(a=>a.command.type==="DECLARE_ATTACK" &&
        a.command.attackerInstanceId===planned.attackerInstanceId && a.command.targetInstanceId===v.opponent.leader.instanceId);
      if(alt && unit.power>=v.opponent.leader.power && unit.power>=target.power)
        return {action:alt,goalId:"avoid-ko-payoff",goal:"Attack the Leader to avoid enabling the opposing Character's On K.O. effect."};
    }
  }
  if(v.prompt || v.battleStep || v.opponent.lifeCount>2)return;
  const target=v.opponent.leader;
  if(v.opponent.board.some(c=>!c.rested && (enemy?.blockers.has(c.cardNumber)||/\[Blocker\]/i.test(c.effect??""))))return;
  const defense=handDefense(hand,v.opponent.activeDon,schemaFor);
  if(defense.unknownEvent)return;
  const split=splitCounterPressure(v,hand,schemaFor,battleCounterBoost);
  if(split)return split;
  const floor=target.power+defense.power;
  const field=new Map([v.self.leader,...v.self.board].map(c=>[c.instanceId,c]));
  const best=v.legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===target.instanceId)
    .map(attack=>{
      const id=attack.command.attackerInstanceId;
      const spend=Math.max(0,Math.ceil((floor-field.get(id).power)/1000));
      const action=spend?v.legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===id):attack;
      return {action,spend};
    }).filter(o=>o.action && o.spend<=v.self.activeDon).sort((a,b)=>a.spend-b.spend)[0];
  const imminentCombo=enemy && hand.some(c=>enemy.partners.has(c.cardNumber));
  const partnerCost=own?Math.max(0,...v.self.hand.filter(c=>own.partners.has(c.cardNumber)&&c.cost<=v.self.activeDon).map(c=>c.cost)):0;
  if(best && (v.opponent.lifeCount===0 || (imminentCombo && best.spend<=v.self.activeDon-partnerCost)))return {action:best.action,goalId:"open-hand-pressure",goal:"Pressure the opposing Leader at the threshold supported by the opposing hand. Recheck after each response."};
  // If the opponent holds a known combo payoff, favor a live Leader swing
  // over ending the turn and giving them an uncontested chance to play it.
  if(planned.type==="ADVANCE_PHASE" && enemy && hand.some(c=>enemy.partners.has(c.cardNumber))){
    const action=v.legalActions.find(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===target.instanceId &&
      field.get(a.command.attackerInstanceId).power>=target.power);
    if(action)return {action,goalId:"pressure-before-payoff",goal:"Apply available pressure before the opposing deck can develop its combo."};
  }
}
/** Life is resolved from index zero. Never expose these cards in a seat view or a rationale. */
export function lifeCounterplay(v,planned,battle,ownLife,enemyLife,profiles,catalog){
  if(v.prompt)return;
  const cardAt=(life,index)=>catalog[life[index]?.cardId];
  const useful=(c,profile)=>c && (c.trigger || profile?.partners.has(c.id) || c.counter>=2000);
  if(battle && battle.targetInstanceId===v.self.leader.instanceId && ownLife.length>=2 &&
     battle.attackerPower>=battle.defenderPower && ["USE_COUNTER","USE_COUNTER_EVENT","DECLARE_BLOCKER"].includes(planned.type)){
    const attacker=[v.opponent.leader,...v.opponent.board].find(c=>c.instanceId===battle.attackerInstanceId);
    if(!attacker || /Banish|Double Attack/i.test(attacker.effect??""))return;
    const later=[v.opponent.leader,...v.opponent.board].filter(c=>c.instanceId!==attacker.instanceId && !c.rested &&
      !c.enteredThisTurn && c.power>=v.self.leader.power).length;
    if(later<ownLife.length-1 && useful(cardAt(ownLife,0),profiles[0])){
      const pass=v.legalActions.find(a=>a.command.type==="PASS");
      if(pass)return {action:pass,goalId:"known-life-defense",goal:"Take this survivable hit to conserve defense and gain a useful Life card."};
    }
  }
  if(!battle && planned.type==="DECLARE_ATTACK" && planned.targetInstanceId===v.opponent.leader.instanceId &&
     enemyLife.length>=2){
    const attacker=[v.self.leader,...v.self.board].find(c=>c.instanceId===planned.attackerInstanceId);
    if(!attacker || /Banish/i.test(attacker.effect??""))return;
    const count=/Double Attack/i.test(attacker.effect??"")?2:1;
    if(!enemyLife.slice(0,count).some((_,i)=>useful(cardAt(enemyLife,i),profiles[1])))return;
    const alternatives=v.legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===attacker.instanceId);
    for(const action of alternatives){
      const target=v.opponent.board.find(c=>c.instanceId===action.command.targetInstanceId);
      if(!target || target.power>attacker.power || profiles[1]?.punishKO.has(target.cardNumber))continue;
      if(target.power>=v.self.leader.power || profiles[1]?.partners.has(target.cardNumber) || profiles[1]?.blockers.has(target.cardNumber))
        return {action,goalId:"deny-life-payoff",goal:"Pressure a valuable rested Character before giving the opposing deck a Life payoff."};
    }
  }
}
