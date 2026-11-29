/** Prefer a playable next draw, then defensive value and a new card identity.
 * A returned bottom pile has no immediate draw payoff. Equal cards retain order.
 */
export function planNextDraw(view,command,catalog){
  if(command.type!=="ARRANGE_TOP_CARDS" || command.destination!=="top" || command.orderedInstanceIds.length<2)return;
  const revealed=new Map(view.prompt.cards.map(c=>[c.instanceId,c.cardId]));
  const nextBudget=Math.min(10,10-view.self.donDeckCount+2);
  const value=id=>{
    const card=catalog[revealed.get(id)];
    if(!card)return 0;
    const copies=view.self.hand.filter(c=>c.cardNumber===card.id).length;
    return (card.cost<=nextBudget?3:0)+Math.min(2,(card.counter||0)/1000)+(copies===0?1:0);
  };
  const ordered=command.orderedInstanceIds.toSorted((a,b)=>value(b)-value(a));
  if(ordered.every((id,i)=>id===command.orderedInstanceIds[i]))return;
  return {...command,orderedInstanceIds:ordered};
}
