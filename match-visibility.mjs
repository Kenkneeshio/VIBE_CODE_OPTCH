// Shared-device tables may have several human seats. The saved setup decides
// when the shared screen is allowed to show a player decision.
export function mixedSeats(controllers) {
  const roles=Object.values(controllers ?? {});
  return roles.includes("human") && roles.some(x=>x!=="human");
}

export function legacySeatControllers(lobby, events) {
  if (!lobby || events[0]?.action!=="start" || events[0]?.source!=="human-browser") return;
  const roles={};
  for (const e of events) {
    if(e.action!=="ready" || !lobby.seats.includes(e.seat))continue;
    roles[e.seat]=e.controller==="human-browser"?"human":e.controller==="api-client"?"external":
      e.controller==="local-ai"?"builtin":e.controller;
  }
  if(lobby.seats.every(s=>roles[s]))return roles;
}

export function tableVisibility(view, controllers, developer=false, external=false) {
  if (!controllers)return view;
  const published={...view,controllers};
  if (developer || view.winner || !mixedSeats(controllers))return published;
  const decisionVisible=controllers[view.activePlayer]==="human" || (external && controllers[view.activePlayer]==="external");
  if(view.log)published.log=view.log.map(({observerNote,reason,shortTerm,longTerm,strategyChecks,...facts})=>facts);
  if(decisionVisible)return published;
  const hideHand=player=>{
    if(!player)return player;
    const {hand,...publicFields}=player;
    return publicFields;
  };
  const {prompt,promptId,playSlots,...visible}=published;
  return {...visible,privateDecision:true,legalActions:[],self:hideHand(view.self),opponent:hideHand(view.opponent),
    ...(view.players?{players:view.players.map(hideHand)}:{})};
}

export function publicRecordedMove(e) {
  const {seq,at,controller,revision,seat,action,winner,entry}=e;
  return {seq,at,controller,revision,seat,action,winner,...(entry?{entry:{
    action:entry.action,player:entry.player,turn:entry.turn,table:entry.table,cues:entry.cues,
  }}:{})};
}
