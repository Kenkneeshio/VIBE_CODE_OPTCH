import test from "node:test";
import assert from "node:assert/strict";
import {cards, deck, act, pass, target, start, take, hand, field, giveAvailableDon, attack} from "./fixtures/catalog-commands.mjs";
import {cardClassification, hydrate} from "../catalog-game.mjs";
import {applyOptionalDonCosts} from "../catalog-errata.mjs";

const red = deck("ST01-001", ["EB02-004", "OP01-023", "OP01-018"]);
const green = deck("ST02-001", ["OP05-032", "OP01-043", "OP01-045"]);
const blue = deck("OP01-060", ["OP09-058"]);
const black = deck("ST14-001", ["ST14-014", "OP02-097", "EB01-041"]);

test("OP09-058 main gives the opposing player exactly one eligible return, including after a legacy resume", () => {
  const s = start(blue, red), [p,q] = s.state.players;
  giveAvailableDon(p);
  const event = hand(p, "OP09-058");
  const a = field(q, "OP01-023"), b = field(q, "OP01-018"), expensive = field(q, "EB02-004");
  const m = hydrate(s);
  act(m, {type:"PLAY_CARD", cardInstanceId:event});
  const v = m.observe();
  assert.equal(v.activePlayer, "p2");
  assert.deepEqual(new Set(v.legalActions.map(a=>a.command.selectedInstanceIds?.join())), new Set([a,b]));
  for (const ids of [[], [expensive], [a,b]]) assert.throws(()=>target(m,ids));
  const legacy=structuredClone(m.snapshot());
  delete legacy.errataVersion;
  const f=legacy.state.effectStack.at(-1), prompt=legacy.state.pendingPrompt;
  f.pausedAction.target.controller="OPPONENT";f.pausedAction.target.count={up_to:1};
  f.controller=f.remainingActionsController=prompt.respondingPlayer=0;prompt.options.countMin=0;
  const resumed=hydrate(legacy);
  assert.equal(resumed.observe().activePlayer,"p2");assert.throws(()=>target(resumed,[]));
  target(resumed,[b]);
  target(m,[b]);
  assert.equal(m.observe().phase,"MAIN");
  assert.equal(m.observe().activePlayer,"p1");
  assert.equal(m.observe().opponent.board.some(c=>c.cardNumber==="OP01-018"),false);
  assert.equal(m.snapshot().state.players[1].hand.at(-1).cardId,"OP01-018");
  assert.deepEqual(resumed.observe(),m.observe());
});

test("OP09-058 resolves without a return when the opponent has no eligible Character",()=>{
  const s=start(blue,red),[p,q]=s.state.players;
  giveAvailableDon(p);
  const event=hand(p,"OP09-058"),expensive=field(q,"EB02-004");
  const m=hydrate(s);
  act(m,{type:"PLAY_CARD",cardInstanceId:event});
  assert.equal(m.observe().phase,"MAIN");assert.equal(m.observe().activePlayer,"p1");
  assert.equal(m.observe().opponent.board[0].instanceId,expensive);
  assert.equal(m.observe().self.trash.at(-1).cardNumber,"OP09-058");
});

function attackPica(eligible) {
  const s=start(red,green,"p2"), [,p]=s.state.players;
  giveAvailableDon(p);
  const inHand=hand(p,"OP05-032");
  const game=hydrate(s);
  act(game,{type:"PLAY_CARD",cardInstanceId:inHand});
  const snapshot=game.snapshot();
  const owner=snapshot.state.players[1],attacking=snapshot.state.players[0];
  const pica=owner.characters.find(c=>c?.cardId==="OP05-032");
  pica.state="RESTED";pica.turnPlayed=null;
  const otherPica=field(owner,"OP05-032");
  const rested=field(owner,"OP01-045",true);
  const substitutes=eligible?[field(owner,"OP01-043"),field(owner,"OP01-045")]:[];
  snapshot.state.turn.number=4;snapshot.state.turn.activePlayerIndex=0;
  const attacker=field(attacking,"EB02-004"), secondAttacker=field(attacking,"OP01-018");
  const m=hydrate(snapshot);
  attack(m,attacker,pica.instanceId);pass(m);
  return {m,pica:pica.instanceId,otherPica,rested,substitutes,secondAttacker};
}
test("OP05-032 cannot replace its K.O. with an already-rested Character or another Pica",()=>{
  const {m}=attackPica(false);
  assert.equal(m.observe().phase,"MAIN");
  assert.equal(m.snapshot().state.players[1].trash.at(-1).cardId,"OP05-032");
});
test("OP05-032 must rest one eligible Character, and cannot replace a second K.O. that turn",()=>{
  const {m,pica,otherPica,rested,substitutes,secondAttacker}=attackPica(true);
  assert.equal(m.observe().phase,"OPTIONAL_EFFECT");
  act(m,{type:"PLAYER_CHOICE",choiceId:"accept"});
  assert.deepEqual(new Set(m.observe().legalActions.map(a=>a.command.selectedInstanceIds?.join())),new Set(substitutes));
  for(const ids of [[],[pica],[otherPica],[rested]])assert.throws(()=>target(m,ids));
  const legacy=structuredClone(m.snapshot());delete legacy.errataVersion;
  const f=legacy.state.effectStack.at(-1),prompt=legacy.state.pendingPrompt;
  f.pausedAction.target.count={up_to:1};delete f.pausedAction.target.filter.is_active;
  const replacement=legacy.state.activeEffects.find(e=>e.sourceCardInstanceId===pica);
  replacement.modifiers[0].params.replacement_actions=[structuredClone(f.pausedAction)];
  f.validTargets.push(rested);prompt.options.countMin=0;
  prompt.options.validTargets=[...new Set([...prompt.options.validTargets,rested])];
  prompt.options.cards.push(legacy.state.players[1].characters.find(c=>c?.instanceId===rested));
  const resumed=hydrate(legacy);
  assert.throws(()=>target(resumed,[]));assert.throws(()=>target(resumed,[rested]));
  target(resumed,[substitutes[0]]);
  target(m,[substitutes[0]]);
  assert.equal(m.observe().phase,"MAIN");
  assert.deepEqual(resumed.observe(),m.observe());
  assert.equal(m.snapshot().state.players[1].characters.find(c=>c?.instanceId===substitutes[0]).state,"RESTED");
  attack(m,secondAttacker,pica);pass(m);
  assert.equal(m.observe().phase,"MAIN");
  assert.equal(m.snapshot().state.players[1].trash.at(-1).cardId,"OP05-032");
});

test("ST14-014 uses an 8-cost Character on the attacking side to enable the defender's Counter effect",()=>{
  const s=start(red,black),[a,b]=s.state.players;
  s.state.turn.number=4;
  const event=hand(b,"ST14-014");giveAvailableDon(b);
  const large=field(a,"EB02-004");
  const m=hydrate(s);
  attack(m,large,b.leader.instanceId);
  const before=m.observe().self.leader.power;
  act(m,{type:"USE_COUNTER_EVENT",cardInstanceId:event,counterTargetInstanceId:b.leader.instanceId});
  target(m,[b.leader.instanceId]);
  assert.equal(m.observe().self.leader.battlePower,before+3000);
  assert.equal(m.observe().self.trash.at(-1).cardNumber,"ST14-014");
});

test("OP09-058's Life Trigger lets the defending player return zero or one cost-3-or-less Character on either side",()=>{
  const s=start(red,blue),[a,b]=s.state.players;
  s.state.turn.number=4;
  const event=[...b.deck,...b.hand,...b.life].find(c=>c.cardId==="OP09-058");
  [event.cardId,b.life[0].cardId]=[b.life[0].cardId,event.cardId];
  const large=field(a,"EB02-004"),attackerSide=field(a,"OP01-023"),defenderSide=field(b,"EB01-025");
  const m=hydrate(s);attack(m,large,b.leader.instanceId);pass(m);
  act(m,{type:"REVEAL_TRIGGER",reveal:true});
  assert.equal(m.observe().activePlayer,"p2");
  assert.deepEqual(new Set(m.observe().legalActions.map(a=>a.command.selectedInstanceIds?.join())),
    new Set(["",attackerSide,defenderSide]));
  const decline=hydrate(structuredClone(m.snapshot()));
  target(decline,[]);assert.equal(decline.observe().self.board.length,2);
  target(m,[defenderSide]);assert.equal(m.snapshot().state.players[1].hand.at(-1).cardId,"EB01-025");
});

test("Pica can decline the optional replacement and let the K.O. proceed",()=>{
  const {m,substitutes}=attackPica(true);
  pass(m);
  const defender=m.snapshot().state.players[1];
  assert.equal(defender.trash.at(-1).cardId,"OP05-032");
  for(const id of substitutes)assert.equal(defender.characters.find(c=>c?.instanceId===id).state,"ACTIVE");
});

test("OP05-032 offers its controller the choice to spend one DON!! at End Phase",()=>{
  const s=start(red,green,"p2"),p=s.state.players[1],inHand=hand(p,"OP05-032");
  p.donCostArea.push(...p.donDeck.splice(0,4));
  const play=hydrate(s);
  act(play,{type:"PLAY_CARD",cardInstanceId:inHand});
  const played=play.snapshot();played.state.players[1].characters[0].state="RESTED";
  const m=hydrate(played);act(m,{type:"ADVANCE_PHASE"});
  assert.equal(m.observe().activePlayer,"p2");
  assert.equal(m.observe().phase,"OPTIONAL_EFFECT");
  for(const accept of [true,false]){
    const branch=hydrate(structuredClone(m.snapshot()));
    if(accept)act(branch,{type:"PLAYER_CHOICE",choiceId:"accept"});else pass(branch);
    assert.equal(branch.observe().turnPlayer,"p1");
    assert.equal(branch.observe().opponent.board[0].rested,!accept);
    assert.equal(branch.observe().opponent.activeDon,accept?0:1);
  }
});

test("ST14-014's independent Trigger retrieves up to one cost-2-or-less Character from the defender's own trash",()=>{
  const s=start(red,black),[a,b]=s.state.players;
  s.state.turn.number=4;
  const event=[...b.deck,...b.hand,...b.life].find(c=>c.cardId==="ST14-014");
  [event.cardId,b.life[0].cardId]=[b.life[0].cardId,event.cardId];
  const small=take(b,"OP02-097"),large=take(b,"EB01-041");
  for(const c of [small,large]){c.zone="TRASH";b.trash.push(c);}
  const attacker=field(a,"EB02-004");
  const m=hydrate(s);attack(m,attacker,b.leader.instanceId);pass(m);
  act(m,{type:"REVEAL_TRIGGER",reveal:true});
  assert.deepEqual(new Set(m.observe().legalActions.map(a=>a.command.selectedInstanceIds?.join())),new Set(["",small.instanceId]));
  assert.throws(()=>target(m,[large.instanceId]));
  target(m,[small.instanceId]);assert.equal(m.snapshot().state.players[1].hand.at(-1).cardId,small.cardId);
});

test("Sasaki may decline its On Play DON!! return before payment or choose a DON!! and draw exactly once",()=>{
  const purple=deck("ST04-001",["ST04-006"]);
  const s=start(purple,red),p=s.state.players[0];
  giveAvailableDon(p);const card=hand(p,"ST04-006"),cardsBeforePlay=p.hand.length;
  const m=hydrate(s);act(m,{type:"PLAY_CARD",cardInstanceId:card});
  assert.equal(m.observe().phase,"OPTIONAL_EFFECT");
  const decline=hydrate(structuredClone(m.snapshot()));pass(decline);
  assert.equal(decline.observe().phase,"MAIN");
  assert.equal(decline.observe().self.handCount,cardsBeforePlay-1);
  assert.equal(decline.observe().self.donDeckCount,0);
  act(m,{type:"PLAYER_CHOICE",choiceId:"accept"});
  assert.equal(m.observe().phase,"PLAYER_CHOICE");
  assert.throws(()=>pass(m));
  const [pay]=m.observe().legalActions;
  assert.match(pay.command.choiceId,/^don-return-ids:/);
  act(m,pay.command);
  assert.equal(m.observe().phase,"MAIN");
  assert.equal(m.observe().self.handCount,cardsBeforePlay);
  assert.equal(m.observe().self.donDeckCount,1);
});

test("an unconditional On Play draw resolves immediately without offering an extra decision",()=>{
  const s=start(deck("OP01-060",["EB01-023"]),red),p=s.state.players[0];
  giveAvailableDon(p);const card=hand(p,"EB01-023"),cardsBeforePlay=p.hand.length;
  const m=hydrate(s);act(m,{type:"PLAY_CARD",cardInstanceId:card});
  assert.equal(m.observe().phase,"MAIN");
  assert.equal(m.observe().self.handCount,cardsBeforePlay);
});

test("optional DON!! payments only apply to matching automatic timing, printed cost and undeclared optionality",()=>{
  const cost={type:"DON_REST",amount:1};
  const base={category:"auto",trigger:{keyword:"ON_PLAY"},costs:[cost]};
  const printed="[On Play] ①: Draw 1 card.";
  for(const [block,text] of [
    [{...base,flags:{optional:false}},printed],
    [{...base,category:"activate"},printed],
    [{...base,trigger:{keyword:"TRIGGER"}},printed],
    [{...base,trigger:{keyword:"MAIN_EVENT"}},printed],
    [{...base,trigger:{keyword:"COUNTER_EVENT"}},printed],
    [{...base,costs:[{type:"TRASH_FROM_HAND",amount:1}]},printed],
    [{...base,costs:[{type:"DON_REST",amount:2}]},printed],
    [base,"[On Play] Rest 1 of your DON!! cards. [When Attacking] ①: Draw 1 card."],
  ]){
    const schema={effects:[structuredClone(block)]};applyOptionalDonCosts(schema,text);
    assert.deepEqual(schema.effects[0],block);
  }
});

test("printed DON!! cost correction covers each catalog timing and the combined On Play / When Attacking window",()=>{
  for(const [id,effectId] of [
    ["EB02-036","on_ko_search"],["ST04-006","on_play_draw"],
    ["OP03-060","when_attacking_draw_trash"],["OP04-021","on_opponent_attack_rest_don"],
    ["OP05-032","end_turn_set_active"],["ST05-004","on_block_rest_opponent"],
    ["ST10-013","on_play_or_attack_leader_buff"],
  ]){
    const ability=cardClassification(id).effectSchema.effects.find(e=>e.id===effectId);
    assert.equal(ability.flags.optional,true,id);
  }
  for(const id of ["OP09-101","ST04-016","ST04-001"])
    assert.equal(cardClassification(id).effectSchema.effects[0].flags?.optional,undefined,id);
});
