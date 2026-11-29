/** Select among legal singleton payments or friendly bounce targets. */
export function chooseResourceTarget(view,preferred,partners=[]){
  const p=view.prompt;
  if(p?.promptType!=="SELECT_TARGET" || p.countMax!==1)return;
  const discard=/^Trash 1 of your cards in hand\.?$/i.test(p.instruction??"");
  const bounce=/^Return to hand/i.test(p.instruction??"");
  if(!discard && !bounce)return;
  const pool=discard?view.self.hand:view.self.board;
  const actions=view.legalActions.filter(a=>a.command.selectedInstanceIds?.length===1);
  const lookup=id=>pool.find(c=>c.instanceId===id);
  if(actions.length<2 || actions.some(a=>!lookup(a.command.selectedInstanceIds[0])))return;
  if(bounce && !preferred.selectedInstanceIds?.length)return;
  const budget=Math.min(10,12-view.self.donDeckCount);
  const score=card=>{
    if(bounce)return (card.rested?4:0)+(/\[On Play\]/i.test(card.effect??"")?3:0)+
      (card.counter??0)/1000-(card.power??0)/5000;
    const copies=pool.filter(c=>c.cardNumber===card.cardNumber).length;
    return (copies>1?4:0)+(card.cost>budget?2:0)-(card.counter??0)/1000-
      (copies===1 && partners.includes(card.cardNumber)?3:0);
  };
  const scored=actions.map(action=>({action,value:score(lookup(action.command.selectedInstanceIds[0]))}));
  scored.sort((a,b)=>b.value-a.value);
  if(scored[0].value===scored.at(-1).value)return;
  return {action:scored[0].action,goalId:discard?"preserve-hand-resources":"recover-spent-character",
    goal:discard?"Pay with the less useful hand card while preserving Counter power and combo partners.":
      "Recover a spent Character that can provide value when played again."};
}
