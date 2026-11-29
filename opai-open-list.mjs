/** Public deck composition only. Unseen hand, Life and draw order are never inputs. */
export function remainingCopies(list,visible){
  const counts={...list.cards};
  for(const c of [...visible.board,...(visible.stage?[visible.stage]:[]),...visible.trash,...visible.faceUpLife]){
    if(counts[c.cardNumber]>0)counts[c.cardNumber]--;
  }
  return counts;
}

export function possibleCounterCards(list,enemy,catalog){
  const pool=remainingCopies(list,enemy);
  let ordinary=0,premium=0,events=0;
  for(const [id,count] of Object.entries(pool)){
    if(catalog[id]?.kind==="CHARACTER" && catalog[id].counter>0){
      ordinary+=count;
      if(catalog[id].counter>=2000)premium+=count;
    }else if(catalog[id]?.kind==="EVENT" && catalog[id].cost<=enemy.activeDon &&
      /\[Counter\]/i.test(catalog[id].effect||""))events+=count;
  }
  return {possibleSymbols:Math.min(ordinary,enemy.handCount),possiblePremium:Math.min(premium,enemy.handCount),
    possibleEvents:Math.min(events,enemy.handCount)};
}

export function turnOrder(view,own,opponent,catalog){
  if(view.prompt?.effectDescription!=="PREGAME_FIRST_OR_SECOND" || !own || !opponent)return;
  const curve=list=>{
    let parity=0,total=0;
    for(const [id,count] of Object.entries(list.cards)){
      const card=catalog[id];
      if(!card || !["CHARACTER","STAGE"].includes(card.kind) || card.cost<1 || card.cost>6)continue;
      const weight=count*(7-card.cost);
      parity+=(card.cost%2?1:-1)*weight;total+=weight;
    }
    return total?parity/total:0;
  };
  const advantage=curve(own)-0.25*curve(opponent);
  const id=advantage>0.08?"FIRST":"SECOND";
  const action=view.legalActions.find(a=>a.command.choiceId===id);
  if(action)return {action,goalId:"turn-order-curve",goal:
    (id==="FIRST"?"Go first for the odd-cost":"Go second for the even-cost")+
    " opening curve after comparing the two deck lists."};
}
