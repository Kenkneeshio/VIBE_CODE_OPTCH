import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture as createCatalogMatch,hydrate} from "../catalog-game.mjs";

test("at zero Life OPAI pays for Guard Point, targets its Leader and completes a mixed Counter chain",()=>{
  const a={leader:"ST01-001",cards:{"OP01-012":50}};
  const d={leader:"ST01-001",cards:{"ST01-014":25,"OP01-012":25}};
  const m=createCatalogMatch(a,d,"guard-point");m.bot();m.bot();
  const s=m.snapshot(),[attacker,defender]=s.state.players;s.state.turn.number=5;
  defender.life=[];
  defender.donCostArea.push(...defender.donDeck.splice(0,1));
  attacker.donCostArea.push(...attacker.donDeck.splice(0,4));
  defender.deck.push(...defender.hand.splice(0).map(c=>({...c,zone:"DECK"})));
  for(const id of ["ST01-014","OP01-012"]){
    const i=defender.deck.findIndex(c=>c.cardId===id);
    defender.hand.push({...defender.deck.splice(i,1)[0],zone:"HAND"});
  }
  const b=hydrate(s),act=c=>b.command(b.observe().revision,c);
  act({type:"ATTACH_DON",count:3,targetInstanceId:attacker.leader.instanceId});
  act({type:"DECLARE_ATTACK",attackerInstanceId:attacker.leader.instanceId,targetInstanceId:defender.leader.instanceId});
  act({type:"PASS"});
  for(let n=0;n<8 && b.observe().activePlayer==="p2" && !b.observe().winner;n++)b.bot(true,undefined,true);
  assert.ok(!b.observe().winner);
  assert.equal(b.observe().activePlayer,"p1");
  assert.equal(b.snapshot().state.players[1].life.length,0);
  assert.equal(b.snapshot().state.players[1].hand.length,0);
  assert.ok(b.trace.some(t=>t.goalId==="survive-leader-attack"));
});
test("last two cards: OPAI avoids a losing Draw 2 and takes Nami's alternate win",()=>{
  for(const [leader,win] of [["OP01-060",false],["OP03-040",true]]){
    const deck={leader,cards:{"OP03-056":50}},m=createCatalogMatch(deck,deck,"deck-out-proof");
    m.bot();m.bot();
    const s=m.snapshot(),p=s.state.players[0];
    p.deck.splice(2);p.donCostArea.push(...p.donDeck.splice(0,3));
    const b=hydrate(structuredClone(s));
    const play=b.observe().legalActions.find(a=>a.command.type==="PLAY_CARD");
    assert.ok(play);
    b.command(s.revision,play.command);
    assert.equal(b.observe().winner,win?"p1":"p2");
    const bot=hydrate(s);bot.bot(true,undefined,true);
    if(win){assert.equal(bot.observe().winner,"p1");assert.equal(bot.trace.at(-1).goalId,"verified-draw-win");}
    else {assert.ok(!bot.observe().winner);assert.notEqual(bot.trace.at(-1).command.type,"PLAY_CARD");}
  }
});
test("discard and friendly bounce preserve a 2k Counter and a ready attacker",async()=>{
  const {chooseResourceTarget}=await import("../opai-resource-choice.mjs");
  const choices=["a","b","c"].map(id=>({command:{type:"SELECT_TARGET",selectedInstanceIds:[id]}}));
  const cards=[{instanceId:"a",cardNumber:"premium",counter:2000,cost:2},{instanceId:"b",cardNumber:"late",cost:9},{instanceId:"c",cardNumber:"late",cost:9}];
  const v={prompt:{promptType:"SELECT_TARGET",countMax:1,instruction:"Trash 1 of your cards in hand."},
    self:{hand:cards,board:[],donDeckCount:8},legalActions:choices};
  assert.equal(chooseResourceTarget(v,choices[0].command).action,choices[1]);
  v.prompt.instruction="Return to hand up to 1 of your Characters.";
  v.self.board=[{...cards[0],power:6000},{...cards[1],power:1000,rested:true,effect:"[On Play] Draw 1 card."},{...cards[2],power:5000}];
  assert.equal(chooseResourceTarget(v,choices[0].command).action,choices[1]);
  assert.equal(chooseResourceTarget(v,{selectedInstanceIds:[]}),undefined);
});
test("reserve the only blocker for the larger ready attack and avoid unsavable symbol-Counter spending",async()=>{
  const {reserveDefense}=await import("../opai-survival.mjs");
  const block={command:{type:"DECLARE_BLOCKER",blockerInstanceId:"blocker"}},pass={command:{type:"PASS"}};
  const v={battleStep:"BLOCK_STEP",self:{leader:{instanceId:"me"},lifeCount:1,hand:[{instanceId:"counter",counter:1000}]},
    opponent:{leader:{instanceId:"attacker",power:5000,rested:true},board:[{instanceId:"next",power:8000,rested:false}]},legalActions:[block,pass]};
  const b={targetInstanceId:"me",attackerInstanceId:"attacker",attackerPower:5000,defenderPower:5000};
  assert.equal(reserveDefense(v,b,block.command).action,pass);
  v.opponent.board[0].rested=true;assert.equal(reserveDefense(v,b,block.command),undefined);
  v.battleStep="COUNTER_STEP";b.attackerPower=6000;
  const payment={command:{type:"USE_COUNTER",cardInstanceId:"counter",counterTargetInstanceId:"me"}};
  v.legalActions=[payment,pass];assert.equal(reserveDefense(v,b,payment.command).action,pass);
  v.self.hand[0].counter=2000;assert.equal(reserveDefense(v,b,payment.command),undefined);
});
