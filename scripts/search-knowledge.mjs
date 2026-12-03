import assert from "node:assert/strict";

// Each observer has their own deck order and a multiset of revealed opposing
// hand cards. Unknown slots never acquire identities from the simulator state.
export function newKnowledge() {
  return [{order:null, hand:[], blocked:false}, {order:null, hand:[], blocked:false}];
}

export function trackKnowledge(memory, view, command, before, after) {
  const actor=view.activePlayer==="p1"?0:1;
  const events=after.eventLog.slice(before.eventLog.length);
  for (const [seat,k] of memory.entries()) {
    if(k.blocked) continue;
    const opponent=1-seat;
    const old=before.players[seat], current=after.players[seat];
    const order=k.order??Array(old.deck.length).fill(null);
    const arranging=seat===actor && command.type==="ARRANGE_TOP_CARDS";
    let returned=false;
    if(arranging){
      const cards=view.prompt?.cards??[];
      if(!cards.every(c=>c.zone==="DECK" && c.owner===seat)){k.blocked=true;continue;}
      const byId=new Map(cards.map(c=>[c.instanceId,c.cardId]));
      const rest=command.orderedInstanceIds.map(id=>byId.get(id));
      if(rest.some(v=>!v) || !["bottom","top"].includes(command.destination)){k.blocked=true;continue;}
      order.splice(0,cards.length);
      if(command.destination==="bottom") order.push(...rest); else order.unshift(...rest);
      returned=true;
    }
    const beforeEnemy=before.players[opponent].hand.length;
    let additions=0, removals=0;
    for(const {type,playerIndex,payload} of events){
      if(playerIndex===seat){
        if(type==="DECK_SHUFFLED"){order.fill(null);}
        if(type==="CARD_DRAWN")order.shift();
        if(type==="DECK_TOP_LOOKED" && !arranging && !before.pendingPrompt && !after.pendingPrompt){
          // A look and replacement resolved without an observable ordering decision.
          k.blocked=true;
        }
        if(type==="CARDS_PLACED_IN_DECK" && !returned && order.some(Boolean))k.blocked=true;
      }
      if(playerIndex===opponent){
        if(type==="CARDS_REVEALED" && payload.visibility==="BOTH"){
          if(payload.source==="search" && after.players[opponent].hand.length>beforeEnemy){
            k.hand.push(...payload.cards.map(c=>c.cardId));
          }else{k.blocked=true;}
        }
        if(type==="CARD_DRAWN" || type==="CARD_ADDED_TO_HAND_FROM_LIFE")additions++;
      }
    }
    // Public play/counter declarations identify the card that left the hand.
    if(actor===opponent && ["PLAY_CARD","USE_COUNTER","USE_COUNTER_EVENT"].includes(command.type)){
      const number=view.self.hand.find(c=>c.instanceId===command.cardInstanceId)?.cardNumber;
      const idx=k.hand.indexOf(number);
      if(idx>=0)k.hand.splice(idx,1);
      removals++;
    }
    if(k.hand.length && after.players[opponent].hand.length < beforeEnemy+additions-removals)k.blocked=true;
    if(order.length!==current.deck.length){
      if(order.some(Boolean))k.blocked=true;
      k.order=null;
    }else k.order=order.some(Boolean)?order:null;
    // A target menu consisting only of field cards or the chooser's hand
    // discloses no new identity to that chooser. Unsupported hidden effects
    // retain the conservative guard.
    if(seat===actor && view.prompt && !arranging){
      const p=view.prompt;
      if(p.promptType==="SELECT_TARGET"){
        const visible=new Set([...view.self.hand,view.self.leader,...view.self.board,view.self.stage,
          view.opponent.leader,...view.opponent.board,view.opponent.stage].filter(Boolean).map(c=>c.instanceId));
        if(p.cards?.some(c=>!visible.has(c.instanceId)) || p.blindSelection)k.blocked=true;
        if(/(?:top|bottom) of (?:your|the) deck/i.test(p.effectDescription??"") &&
          p.cards?.some(c=>c.zone==="HAND"))k.blocked=true;
      }else if(!["PLAYER_CHOICE","OPTIONAL_EFFECT","REVEAL_TRIGGER","REDISTRIBUTE_DON"].includes(p.promptType))k.blocked=true;
    }
  }
}

export function fillKnownSlots(counts, n, known) {
  const slots=known??Array(n).fill(null);
  assert.equal(slots.length,n);
  for(const id of slots)if(id){assert(counts[id]>0,"Known card exceeds remaining deck list");counts[id]--;}
  return slots;
}
