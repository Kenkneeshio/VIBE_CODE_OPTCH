/** Features use revealed prompt cards, the acting hand, and public table information. */
export function promptFeatures(view,cmd,catalog) {
  if(!view.prompt || !["SELECT_TARGET","ARRANGE_TOP_CARDS"].includes(cmd.type))return;
  const ids=cmd.selectedInstanceIds ?? cmd.keptCardInstanceIds ?? [];
  const context=view.prompt.instruction || view.prompt.effectDescription || view.prompt.promptType;
  const features=[];
  const add=value=>features.push(cmd.type+"|"+value,context+"|"+value);
  add("count="+ids.length);
  if(cmd.destination)add("destination="+cmd.destination);
  for(const id of ids){
    const shown=view.prompt.cards?.find(c=>c.instanceId===id);
    if(!shown)continue;
    const card=catalog[shown.cardId];
    if(!card)continue;
    const friendly=[view.self.leader,...view.self.board,...view.self.hand].find(c=>c.instanceId===id);
    const other=[view.opponent.leader,...view.opponent.board].find(c=>c.instanceId===id);
    const unit=friendly || other;
    add("card="+shown.cardId);
    add("side="+(friendly?"self":other?"opponent":"revealed"));
    add("zone="+shown.zone);
    add("kind="+card.kind);
    add("cost="+(unit?.cost??card.cost));
    add("power="+Math.floor((unit?.power??card.power??0)/1000));
    add("counter="+(unit?.counter??card.counter??0));
    add("copies="+Math.min(2,view.self.hand.filter(c=>c.cardNumber===shown.cardId).length));
    if(unit?.rested)add("rested");
    if(card.trigger)add("trigger");
    if(card.effect?.includes("[Blocker]"))add("blocker-text");
  }
  return features;
}
export function promptPreference(view,catalog,weights) {
  if(!weights || !view.prompt || view.legalActions.length<2)return;
  const ranked=[];
  for(const action of view.legalActions){
    const features=promptFeatures(view,action.command,catalog);
    if(!features)return;
    ranked.push({action,score:features.reduce((sum,k)=>sum+(weights[k] || 0),0)});
  }
  ranked.sort((a,b)=>b.score-a.score);
  // Equivalent copies can tie. Compare against the best distinctly lower score.
  if(ranked[0].score-ranked.at(-1).score<0.5)return;
  return ranked[0].action;
}
