/** At the edge of deck-out, verify immediate outcomes of bare draw Events only.
 * Outcome probing is limited to unconditional self-draws with no other actions.
 */
export function terminalDraws(view,choices,schemaFor,probe){
  const events=new Map(),hand=new Map(view.self.hand.map(c=>[c.instanceId,c]));
  for(const [cmd] of choices){
    if(cmd.type!=="PLAY_CARD")continue;
    const card=hand.get(cmd.cardInstanceId);
    if(!card || events.has(card.cardNumber))continue;
    const schema=schemaFor(card.cardNumber);
    if(schema?.card_type!=="Event")continue;
    const main=schema.effects?.find(e=>e.trigger?.keyword==="MAIN_EVENT");
    const draw=main?.actions?.[0];
    if(!main || main.conditions || main.costs?.length || main.actions.length!==1 || draw.type!=="DRAW" ||
      draw.target || draw.conditions || !Number.isInteger(draw.params?.amount) || draw.params.amount<view.self.deckCount)continue;
    events.set(card.cardNumber,probe(cmd));
  }
  const outcome=([cmd])=>cmd.type==="PLAY_CARD"?events.get(hand.get(cmd.cardInstanceId)?.cardNumber):undefined;
  const win=choices.find(a=>outcome(a)===view.activePlayer);
  if(win)return {choices:[win,...choices.filter(a=>a!==win)],goalId:"verified-draw-win",goal:"This draw immediately wins under the Leader's deck-out rule."};
  if(outcome(choices[0]) && choices.some(a=>!outcome(a)))return {choices:choices.filter(a=>!outcome(a)),goalId:"avoid-deck-out",goal:"Preserve the deck because this draw immediately loses."};
}
