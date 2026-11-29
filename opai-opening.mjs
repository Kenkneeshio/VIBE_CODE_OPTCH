export function openingDecision(view,catalog,goals){
  if(view.prompt?.effectDescription!=="PREGAME_MULLIGAN")return;
  const hand=view.self.hand;
  const first=view.activePlayer===view.turnPlayer;
  const firstBudget=first?1:2, secondBudget=first?3:4;
  const plays=hand.filter(c=>["CHARACTER","STAGE"].includes(catalog[c.cardNumber]?.kind));
  const early=plays.some(c=>c.cost<=firstBudget);
  const follow=plays.some(c=>c.cost<=secondBudget);
  const defense=hand.reduce((sum,c)=>sum+(c.counter||0),0);
  const search=plays.some(c=>c.cost<=secondBudget && /look at .*cards? from the top/i.test(c.effect||""));
  const partner=goals.some(g=>g.leader===view.self.leader.cardNumber &&
    hand.some(c=>g.partners.includes(c.cardNumber) && c.cost<=secondBudget));
  const keep=follow && (early || search || partner || defense>=4000);
  const action=view.legalActions.find(a=>a.command.choiceId===(keep?"KEEP":"REDRAW"));
  if(action)return {action,goalId:"opening-hand",goal:
    (keep?"Keep":"Redraw")+" with "+plays.filter(c=>c.cost<=secondBudget).length+
    " affordable early plays and "+defense+" total hand Counter."};
}
