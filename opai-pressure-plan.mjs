/** Compare ordinary Leader attack sequences on a visible board. Stop at the next choice;
 * keyword effects, defense, and future draws are not resolved by this projection. */
export function planPressure(view,planned){
  const {self,opponent,legalActions}=view;
  if(view.prompt || view.battleStep || opponent.lifeCount>2)return;
  if(!["DECLARE_ATTACK","ATTACH_DON","ADVANCE_PHASE"].includes(planned.type))return;
  if(planned.type==="DECLARE_ATTACK" && planned.targetInstanceId!==opponent.leader.instanceId)return;
  const field=[self.leader,...self.board];
  const candidates=[];
  for(const card of field){
    const attack=legalActions.find(a=>a.command.type==="DECLARE_ATTACK" &&
      a.command.attackerInstanceId===card.instanceId && a.command.targetInstanceId===opponent.leader.instanceId);
    if(!attack)continue;
    const attach=legalActions.find(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===card.instanceId);
    candidates.push({card,attack,attach,gap:card.power-opponent.leader.power});
  }
  if(candidates.length<2)return;
  const budget=self.activeDon;
  // Value each additional live attack, then the Counter it demands. Cap the estimated
  // value of power on a single swing: a blocker or taking Life can absorb that swing.
  const score=gap=>gap<0?0:4+Math.min(4,Math.floor(gap/1000)+1);
  const cache=new Map();
  function best(index,don){
    if(index===candidates.length)return {value:0,allocation:[],used:0};
    const key=index+"/"+don;
    if(cache.has(key))return cache.get(key);
    const c=candidates[index];
    let result;
    for(let spend=0;spend<=(c.attach?don:0);spend++){
      const next=best(index+1,don-spend);
      const value=score(c.gap+1000*spend)+next.value,used=spend+next.used;
      if(!result || value>result.value || (value===result.value && used<result.used))
        result={value,used,allocation:[spend,...next.allocation]};
    }
    cache.set(key,result);
    return result;
  }
  const line=best(0,budget);
  const live=candidates.map((c,i)=>({...c,spend:line.allocation[i]})).filter(c=>c.gap+1000*c.spend>=0);
  if(!live.length)return;
  // Take a live swing before committing DON!! where possible so the next decision
  // can use the opponent's revealed response.
  live.sort((a,b)=>a.spend-b.spend || a.gap-b.gap);
  const first=live[0], action=first.spend?first.attach:first.attack;
  const attacks=live.map(c=>({attacker:c.card.instanceId,power:c.card.power+1000*c.spend,
    counterNeeded:1000*(Math.floor((c.gap+1000*c.spend)/1000)+1)}));
  return {action,attacks,goalId:"compare-attack-lines",goal:"Project "+live.length+" live Leader attacks ("+
    attacks.map(a=>a.power+" power, +"+a.counterNeeded+" Counter needed").join("; ")+") using "+line.used+
    " of "+budget+" active DON!!. Reassess after the opponent responds."};
}
export function attackBeforeReplacement(view,planned){
  if(planned.type!=="PLAY_CARD" || !Number.isInteger(planned.position) || view.self.board.length!==5)return;
  const leaving=view.self.board[planned.position];
  const attack=view.legalActions.find(a=>a.command.type==="DECLARE_ATTACK" &&
    a.command.attackerInstanceId===leaving.instanceId && a.command.targetInstanceId===view.opponent.leader.instanceId);
  if(!attack || leaving.power<view.opponent.leader.power)return;
  return {action:attack,goalId:"attack-before-replacement",goal:"Use the outgoing Character's live Leader attack before spending its slot."};
}
