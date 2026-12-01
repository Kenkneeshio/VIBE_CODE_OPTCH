import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const json=file=>JSON.parse(readFileSync(new URL("../"+file,import.meta.url)));
const cards=json("data/cards.json");
const list=json("public/preloaded-decks.json").find(d=>d.leader==="OP13-003");
const roger=catalogDeck(readDeck(list.text,cards,json("data/oppp-print-codes.json"),new Set(Object.keys(cards))));

function start(seed="rules-roger",first="p1"){
  const match=createCatalogMatch(roger,roger,seed,first);
  while(match.observe().phase!=="MAIN"){
    const v=match.observe();
    match.act(v.revision,v.legalActions.find(a=>a.command.choiceId==="KEEP").actionId);
  }
  return match;
}
function act(match,command){match.command(match.observe().revision,command);}
function end(match){act(match,{type:"ADVANCE_PHASE"});}

// Stage a particular hand without creating extra copies or changing public zone sizes.
function moveToHand(p,id,slot){
  if(p.hand[slot].cardId!==id){
    const source=[p.deck,p.life,p.hand].find(zone=>zone.some(c=>c.cardId===id));
    const i=source.findIndex(c=>c.cardId===id);
    [source[i].cardId,p.hand[slot].cardId]=[p.hand[slot].cardId,source[i].cardId];
  }
  return p.hand[slot].instanceId;
}

// https://en.onepiece-cardgame.com/pdf/qa_op13.pdf — OP13-003: neither player's first DON!! phase gives a card to Roger.
test("Roger's first two turns respect opening draw, attack restrictions and the leader's DON!! replacement",()=>{
  for(const first of ["p1","p2"]){
    const m=start("roger-first-"+first,first);
    for(const [active,attached,power,canAttack,handSize] of [
      [1,0,5000,false,5],[2,0,5000,false,6],[2,1,6000,true,6],[3,1,6000,true,7]
    ]){
      const v=m.observe();
      assert.equal(v.self.activeDon,active);
      assert.equal(v.self.leader.don,attached);
      assert.equal(v.self.leader.power,power);
      assert.equal(v.self.hand.length,handSize);
      assert.equal(v.legalActions.some(a=>a.command.type==="DECLARE_ATTACK"),canAttack);
      if(!canAttack){
        assert.throws(()=>act(m,{type:"DECLARE_ATTACK",attackerInstanceId:v.self.leader.instanceId,targetInstanceId:v.opponent.leader.instanceId}));
        assert.equal(m.observe().revision,v.revision);
      }
      end(m);
    }
  }
});

test("Yamato may decline ramp; taking the tenth DON!! adds it rested and immediately restores Roger's printed power",()=>{
  const s=start().snapshot(),p=s.state.players[0],yamato=moveToHand(p,"OP17-074",0);
  p.donCostArea.push(...p.donDeck.splice(0,8));
  const m=hydrate(s);
  act(m,{type:"PLAY_CARD",cardInstanceId:yamato});
  const choice=m.observe();
  assert.equal(choice.self.leader.power,5000);
  assert.deepEqual(choice.legalActions.map(a=>a.summary),["0","1"]);
  for(const pick of choice.legalActions){
    const copy=hydrate(structuredClone(m.snapshot()));
    copy.act(choice.revision,pick.actionId);
    const after=copy.snapshot().state.players[0];
    const added=Number(pick.summary);
    assert.equal(after.donDeck.length,1-added);
    assert.equal(after.donCostArea.filter(d=>d.state==="ACTIVE").length,choice.self.activeDon);
    assert.equal(copy.observe().self.leader.power,added?7000:5000);
  }
});

// Official ST23â€“28 Q&A, ST23-001: DON!! can raise current power high enough for Uta.
test("Uta's reduced hand cost uses modified Character power and charges exactly two DON!!",()=>{
  const s=start().snapshot(),p=s.state.players[0];
  const bullet=moveToHand(p,"OP13-068",0),uta=moveToHand(p,"ST23-001",1);
  p.donCostArea.push(...p.donDeck.splice(0));
  const m=hydrate(s);
  act(m,{type:"PLAY_CARD",cardInstanceId:bullet});
  act(m,{type:"ATTACH_DON",targetInstanceId:m.observe().self.board[0].instanceId,count:3});
  let v=m.observe();
  assert.equal(v.self.board[0].power,9000);
  assert.equal(v.self.hand.find(c=>c.instanceId===uta).cost,6);
  assert.throws(()=>act(m,{type:"PLAY_CARD",cardInstanceId:uta}));
  assert.equal(m.observe().revision,v.revision);
  act(m,{type:"ATTACH_DON",targetInstanceId:m.observe().self.board[0].instanceId,count:1});
  v=m.observe();
  assert.equal(v.self.board[0].power,10000);
  assert.equal(v.self.hand.find(c=>c.instanceId===uta).cost,2);
  act(m,{type:"PLAY_CARD",cardInstanceId:uta});
  assert.equal(m.observe().self.activeDon,v.self.activeDon-2);
});

test("a seeded Roger mirror conserves every card and DON!! identity across every accepted action",()=>{
  const m=start("roger-exact-inventory");
  function inventory(p){
    const assets=[p.leader,...p.characters,p.stage].filter(Boolean);
    const zones=[...assets,...p.hand,...p.life,...p.deck,...p.trash];
    // A zone change may issue a new instance ID, but a live ID belongs to exactly one zone.
    assert.equal(new Set(zones.map(c=>c.instanceId)).size,zones.length);
    const ordinary=zones.map(c=>c.cardId).sort();
    const don=[...p.donDeck,...p.donCostArea,...assets.flatMap(c=>c.attachedDon??[])].map(c=>c.instanceId).sort();
    return {ordinary,don};
  }
  const expected=m.snapshot().state.players.map(inventory);
  for(const {ordinary,don} of expected){assert.equal(ordinary.length,51);assert.equal(new Set(don).size,10);}
  let v=m.observe(),moves=0;
  while(!v.winner && moves++<1000){
    v=m.bot(false,undefined,false,false,false,false,0);
    assert.deepEqual(m.snapshot().state.players.map(inventory),expected);
  }
  assert.ok(v.winner);
});


// https://en.onepiece-cardgame.com/pdf/qa_rules.pdf — Keyword Effects: Double Attack damages twice but cannot finish a Leader at one Life.
test("Newgate gives Roger Double Attack on his own turn; one Life survives and zero Life loses",()=>{
  for(const initialLife of [0,1,2]){
    const s=start().snapshot(),[p,q]=s.state.players;
    const newgate=moveToHand(p,"OP16-003",0);
    s.state.turn.number=4;
    p.donCostArea.push(...p.donDeck.splice(0));
    q.hand.push(...q.life.splice(initialLife).map(c=>({...q.hand[0],instanceId:c.instanceId,cardId:c.cardId})));
    const m=hydrate(s);
    act(m,{type:"PLAY_CARD",cardInstanceId:newgate});
    if(m.observe().phase==="OPTIONAL_EFFECT")act(m,{type:"PASS"});
    const v=m.observe();
    assert.equal(v.self.leader.power,9000);
    act(m,{type:"DECLARE_ATTACK",attackerInstanceId:v.self.leader.instanceId,targetInstanceId:v.opponent.leader.instanceId});
    for(const phase of ["BLOCK_STEP","COUNTER_STEP"]){
      assert.equal(m.observe().phase,phase);
      act(m,{type:"PASS"});
    }
    assert.equal(m.snapshot().state.players[1].life.length,0);
    if(initialLife===0)assert.equal(m.observe().winner,"p1");
    else{
      assert.ok(!m.observe().winner);
      end(m);
      assert.equal(m.observe().opponent.leader.power,7000);
    }
  }
});


test("Shanks searches only Roger Pirates other than Shanks and freely orders the remainder on the bottom",()=>{
  const s=start().snapshot(),p=s.state.players[0],shanks=moveToHand(p,"OP13-065",0);
  const reveal=["OP13-065","OP13-072","OP13-068","ST23-001","OP09-004"];
  reveal.forEach((id,slot)=>{
    const j=p.deck.findIndex((c,index)=>index>=slot && c.cardId===id);
    assert.notEqual(j,-1);
    [p.deck[j],p.deck[slot]]=[p.deck[slot],p.deck[j]];
  });
  const m=hydrate(s);
  act(m,{type:"PLAY_CARD",cardInstanceId:shanks});
  const v=m.observe();
  assert.equal(v.phase,"ARRANGE_TOP_CARDS");
  const ids=v.prompt.cards.map(c=>c.instanceId);
  assert.deepEqual(new Set(v.prompt.validTargets),new Set([ids[1],ids[2]]));
  const legacy=hydrate({...structuredClone(m.snapshot()),optionsVersion:3}).observe();
  assert.equal(legacy.legalActions.length,3);
  assert.deepEqual(v.legalActions.slice(0,3),legacy.legalActions);
  // No keep: five factorial. Each of two eligible keeps leaves four factorial orders.
  assert.equal(v.legalActions.length,120+2*24);
  assert.equal(new Set(v.legalActions.map(a=>JSON.stringify(a.command))).size,v.legalActions.length);
  const keep=v.legalActions.find(a=>a.command.keptCardInstanceId===ids[2]).command;
  for(const forged of [
    {...keep,destination:"top"},
    {...keep,keptCardInstanceId:ids[0],keptCardInstanceIds:[ids[0]],orderedInstanceIds:ids.slice(1)},
    {...keep,orderedInstanceIds:[ids[0],ids[0],ids[3],ids[4]]}
  ]){
    assert.throws(()=>act(m,forged));
    assert.equal(m.observe().revision,v.revision);
  }
  const reversed=[...keep.orderedInstanceIds].reverse();
  const indexed=v.legalActions.find(a=>a.command.keptCardInstanceId===keep.keptCardInstanceId &&
    a.command.orderedInstanceIds.every((id,i)=>id===reversed[i]));
  assert.ok(indexed.orderVariant);
  m.act(v.revision,indexed.actionId);
  const after=m.snapshot().state.players[0];
  assert.equal(after.hand.at(-1).cardId,"OP13-068");
  assert.deepEqual(after.deck.slice(-4).map(c=>c.cardId),["OP09-004","ST23-001","OP13-072","OP13-065"]);
});

test("P-107 checks either player's board separately on play and its power expires at the opponent's next End Phase",()=>{
  for(const [own,opposing,boost] of [[8,8,0],[8,10,2000],[10,8,2000]]){
    const s=start().snapshot(),[p,q]=s.state.players;
    const character=moveToHand(p,"P-107",0);
    p.donCostArea.push(...p.donDeck.splice(0,own-p.donCostArea.length));
    q.donCostArea.push(...q.donDeck.splice(0,opposing-q.donCostArea.length));
    const m=hydrate(s),base=m.observe().self.leader.power;
    act(m,{type:"PLAY_CARD",cardInstanceId:character});
    assert.equal(m.observe().self.leader.power,base+boost);
    end(m);
    assert.equal(m.observe().opponent.leader.power,base+boost);
    end(m);
    // At least eight own DON!! at setup guarantees ten after Roger's next DON!! phase.
    const leader=m.observe().self.leader;
    assert.equal(leader.power,7000+1000*leader.don);
  }
});
