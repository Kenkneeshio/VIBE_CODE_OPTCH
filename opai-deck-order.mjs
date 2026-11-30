/** The engine stores the next draw at deck[0]. Read the live piles after every
 * shuffle or reorder. Only use the exact window inspected by the chosen play.
 */
export function deckOrderMove(v,planned,ownDeck,enemyDeck,profiles,catalog,schemaFor){
  if(v.prompt || v.battleStep || !ownDeck.length || !["PLAY_CARD","ADVANCE_PHASE","ATTACH_DON"].includes(planned.type))return;
  const [own,enemy]=profiles;
  // Preserve ready lethal attacks and the engine's special deck-out handling.
  if(v.opponent.lifeCount===0 || v.self.deckCount<=2)return;
  const held=new Set(v.self.hand.map(c=>c.cardNumber)),hand=new Map(v.self.hand.map(c=>[c.instanceId,c]));
  const playable=v.legalActions.filter(a=>a.command.type==="PLAY_CARD" && a.command.position===undefined);
  let best,topScore=0,emptySearch=false;
  for(const action of playable){
    const c=hand.get(action.command.cardInstanceId),schema=schemaFor(c.cardNumber);
    const key=schema?.card_type==="Event"?"MAIN_EVENT":"ON_PLAY";
    const block=schema?.effects?.find(e=>e.trigger?.keyword===key);
    if(!block || block.conditions || block.costs?.length || block.actions?.length!==1)continue;
    const [op]=block.actions,params=op.params??{};
    let hits;
    if(op.type==="DRAW" && Number.isInteger(params.amount) && params.amount>0 && params.amount<v.self.deckCount){
      hits=ownDeck.slice(0,params.amount);
    }else if(op.type==="SEARCH_DECK" && Number.isInteger(params.look_at)){
      const filter=params.filter;
      if(!filter || !supported(filter))continue;
      hits=ownDeck.slice(0,params.look_at).filter(c=>matches(catalog[c.cardId],filter));
      if(!hits.length && planned.cardInstanceId===c.instanceId)emptySearch=true;
    }else continue;
    const value=Math.max(0,...hits.map(c=>own?.partners.has(c.cardId)&&!held.has(c.cardId)?5:
      (catalog[c.cardId]?.counter>=2000 && v.self.lifeCount<=2)?3:0));
    if(value>topScore){topScore=value;best=action;}
  }
  if(best)return {action:best,goalId:"known-draw-payoff",goal:"Use the current deck order to secure an available combo or defensive card."};
  const next=enemyDeck[0]?.cardId;
  if((emptySearch || planned.type==="ADVANCE_PHASE") && (emptySearch || enemy?.partners.has(next))){
    const field=[v.self.leader,...v.self.board];
    const attack=v.legalActions.find(a=>a.command.type==="DECLARE_ATTACK" && a.command.targetInstanceId===v.opponent.leader.instanceId &&
      field.find(c=>c.instanceId===a.command.attackerInstanceId)?.power>=v.opponent.leader.power);
    if(attack)return {action:attack,goalId:"known-draw-pressure",goal:"Take the available attack before the known draw or an unproductive search."};
  }
}
function supported(f){
  return Object.keys(f).every(k=>["traits","exclude_name","card_type","any_of"].includes(k)) &&
    (!f.any_of || f.any_of.every(supported));
}
function matches(c,f){
  return c && (!f.any_of || f.any_of.some(option=>matches(c,option))) && (!f.card_type || c.kind===f.card_type) &&
    (!f.exclude_name || c.name!==f.exclude_name) && (!f.traits || f.traits.some(t=>c.traits.includes(t)));
}
