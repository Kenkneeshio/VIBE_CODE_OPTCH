/** Look ahead through ordinary Leader attacks using public board information.
 * Model unknown defense twice: no symbol Counters, or one +2000 per hand card.
 * A Life card taken in the second scenario can also be used as a Counter.
 * These are estimated lines; printed reactions can change the actual battle.
 */
export function compareBattleReplies(view,planned,possible){
  if(view.prompt || view.battleStep || planned.type!=="DECLARE_ATTACK" ||
     planned.targetInstanceId!==view.opponent.leader.instanceId)return;
  const enemy=view.opponent;
  const actions=view.legalActions.filter(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===enemy.leader.instanceId);
  const attackers=actions.map(a=>[view.self.leader,...view.self.board].find(c=>c.instanceId===a.command.attackerInstanceId));
  if(actions.length<2 || actions.length>3 || attackers.some(c=>!c || c.power<enemy.leader.power ||
    /\[When Attacking\]|\[Double Attack\]|\[Banish\]|\[Unblockable\]/i.test(c.effect||"")))return;
  const blockers=enemy.board.filter(c=>!c.rested && /^\[Blocker\]/i.test(c.effect||""));
  if(blockers.length>2)return;
  const allAttackers=(1<<attackers.length)-1,allBlockers=(1<<blockers.length)-1;
  let nodes=0;
  function scenario(premium){
    const memo=new Map();
    function afterAttack(i,left,blocks,life,hand){
      nodes++;
      const power=attackers[i].power;
      // Life and the subsequent attacking player's choice are valued from the attacking seat.
      // Terminal score dominates all resource exchanges within this three-attack horizon.
      let worst=life===0?100:5+continuation(left,blocks,life-1,hand+Number(premium));
      const cost=Math.floor((power-enemy.leader.power)/2000)+1;
      if(premium && hand>=cost)worst=Math.min(worst,cost+continuation(left,blocks,life,hand-cost));
      for(let b=0;b<blockers.length;b++)if(blocks&(1<<b)){
        const loss=power>=blockers[b].power?2:0;
        worst=Math.min(worst,loss+continuation(left,blocks&~(1<<b),life,hand));
      }
      return worst;
    }
    function continuation(left,blocks,life,hand){
      if(!left)return 0;
      const key=[left,blocks,life,hand].join("/");
      if(memo.has(key))return memo.get(key);
      let best=-Infinity;
      for(let i=0;i<attackers.length;i++)if(left&(1<<i))
        best=Math.max(best,afterAttack(i,left&~(1<<i),blocks,life,hand));
      memo.set(key,best);return best;
    }
    return attackers.map((_,i)=>afterAttack(i,allAttackers&~(1<<i),allBlockers,enemy.lifeCount,premium?(possible?.possibleSymbols??enemy.handCount):0));
  }
  const low=scenario(false),high=scenario(true);
  const scores=low.map((value,i)=>value+high[i]);
  const current=actions.findIndex(a=>a.command.attackerInstanceId===planned.attackerInstanceId);
  if(current<0)return;
  const best=scores.indexOf(Math.max(...scores));
  if(scores[best]<=scores[current])return;
  return {action:actions[best],nodes,goalId:"compare-battle-replies",goal:
    "Compared taking Life, blocking and possible hand Counters across "+attackers.length+
    " attacks. This order scores higher across the two hidden-hand scenarios."};
}
