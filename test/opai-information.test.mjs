import {test} from "node:test";
import assert from "node:assert/strict";
import {createCatalogRulesFixture as createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {deckOrderMove} from "../opai-deck-order.mjs";
import {handDefense,profileFor} from "../opai-open-hand.mjs";
import {readFileSync} from "node:fs";
import {batchConfig} from "../developer-batch.mjs";
const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
const cards=load("data/cards.json");
test("default local decisions read only this opponent's hand and choose the required attack threshold",()=>{
  const d={leader:"ST01-001",cards:{"OP01-012":25,"ST01-006":25}};
  const m=createCatalogMatch(d,d,"open-hand-test");m.bot();m.bot();
  const s=m.snapshot(),[a,b]=s.state.players;s.state.turn.number=4;b.life=[];b.hand=b.hand.slice(0,1);
  a.donCostArea.push(...a.donDeck.splice(0,3));
  function branch(counter,open){
    const snap=structuredClone(s);snap.state.players[1].hand[0].cardId=counter?"OP01-012":"ST01-006";
    const duel=hydrate(snap),before=duel.observe();
    duel.bot(true,undefined,true,open);
    return {before,entry:duel.trace.at(-1)};
  }
  const blank=branch(false),counter=branch(true);
  assert.deepEqual(blank.before,counter.before);
  assert.equal(blank.entry.command.type,"DECLARE_ATTACK");
  assert.equal(counter.entry.command.type,"ATTACH_DON");
  assert.ok(counter.entry.openHand && counter.entry.deckOrder);
  assert.deepEqual(branch(false,false).entry.command,branch(true,false).entry.command);
});
test("exact deck order changes a search decision with the same list and public state",()=>{
  const play={command:{type:"PLAY_CARD",cardInstanceId:"searcher"}},end={type:"ADVANCE_PHASE"};
  const deck={leader:"OP07-097",cards:{"OP07-111":4,"OP07-101":4}};
  const p=profileFor(deck,cards);
  const v={self:{leader:{instanceId:"leader"},hand:[{instanceId:"searcher",cardNumber:"OP07-111"}],board:[],deckCount:8,lifeCount:3},
    opponent:{leader:{instanceId:"enemy",power:5000},lifeCount:3},legalActions:[play,{command:end}]};
  const schema={card_type:"Character",effects:[{trigger:{keyword:"ON_PLAY"},actions:[{type:"SEARCH_DECK",params:{look_at:1,filter:{traits:["Egghead"],exclude_name:"Lilith"}}}]}]};
  assert.equal(deckOrderMove(v,end,[{cardId:"OP07-101"},{cardId:"OP01-012"}],[],[p,p],cards,()=>schema).action,play);
  assert.equal(deckOrderMove(v,end,[{cardId:"OP01-012"},{cardId:"OP07-101"}],[],[p,p],cards,()=>schema),undefined);
  assert.equal(handDefense([],0,()=>null).power,0);
});
test("developer settings default on for local seats and force both off for Astra",()=>{
  const d=load("public/preloaded-decks.json")[0],local={...d,version:"Opai20261129v6.4"};
  const config=seats=>batchConfig({format:"1v1",first:"coin",rounds:1,seed:"defaults",seats},true).seats.map(s=>[s.openHand,s.deckOrder,s.knownLife]);
  assert.deepEqual(config([local,{...local,version:"gpt-6.2-astra",openHand:true,deckOrder:true,knownLife:true}]),[[true,true,true],[false,false,false]]);
  assert.deepEqual(config([local,{...local,openHand:false,deckOrder:false,knownLife:false}]),[[true,true,true],[false,false,false]]);
});
test("Life counterplay distinguishes the next card from deeper Life on both sides",async()=>{
  const {lifeCounterplay}=await import("../opai-open-hand.mjs");
  const good={cardId:"OP07-111"},blank={cardId:"ST01-006"};
  const own={instanceId:"own",power:5000},opp={instanceId:"opp",power:5000,rested:true};
  const unit={instanceId:"engine",cardNumber:"OP01-012",power:5000,rested:true};
  const pass={command:{type:"PASS"}},body={command:{type:"DECLARE_ATTACK",attackerInstanceId:"own",targetInstanceId:"engine"}};
  const v={self:{leader:own,board:[]},opponent:{leader:opp,board:[unit]},legalActions:[pass,body]};
  const battle={attackerInstanceId:"opp",targetInstanceId:"own",attackerPower:5000,defenderPower:5000};
  const testLife=(b,cmd,mine,theirs)=>lifeCounterplay(v,cmd,b,mine,theirs,[],cards)?.action;
  assert.equal(testLife(battle,{type:"USE_COUNTER"},[good,blank],[]),pass);
  assert.equal(testLife(battle,{type:"USE_COUNTER"},[blank,good],[]),undefined);
  const attack={...body.command,targetInstanceId:"opp"};
  assert.equal(testLife(null,attack,[],[good,blank]),body);
  assert.equal(testLife(null,attack,[],[blank,good]),undefined);
});
test("the opposing deck's next combo draw can change when OPAI applies pressure",()=>{
  const profile=profileFor({leader:"OP07-097",cards:{"OP07-101":4,"OP07-111":4}},cards);
  const attack={command:{type:"DECLARE_ATTACK",attackerInstanceId:"a",targetInstanceId:"b"}},end={type:"ADVANCE_PHASE"};
  const v={self:{hand:[],board:[],deckCount:10,leader:{instanceId:"a",power:5000}},opponent:{lifeCount:3,leader:{instanceId:"b",power:5000}},legalActions:[attack,{command:end}]};
  const first=[{cardId:"OP07-101"},{cardId:"ST01-006"}];
  const result=enemy=>deckOrderMove(v,end,[{cardId:"OP01-012"}],enemy,[profile,profile],cards,()=>null)?.action;
  assert.equal(result(first),attack);assert.equal(result(first.toReversed()),undefined);
});
test("profiles include reachable printed combinations and exclude missing partners",()=>{
  const list={leader:"EB03-001",cards:{"OP18-006":4}};
  const profile=profileFor(list,cards);
  assert.ok(profile.printedCombos.some(g=>g.payoff==="OP18-006" && g.enablers.includes("EB03-001")));
  assert.equal(profile.partners.has("OP07-101"),false);
});
test("Counter counting cannot reuse one 2k card or spend one active DON!! twice",async()=>{
  const {canStopBoth}=await import("../opai-counter-count.mjs");
  const symbol=power=>({power,cost:0}),event={power:3000,cost:1};
  assert.equal(canStopBoth(1,1,[symbol(2000)],0),false);
  assert.equal(canStopBoth(1,1,[symbol(1000),symbol(1000)],0),true);
  assert.equal(canStopBoth(2001,2001,[event,event],1),false);
  assert.equal(canStopBoth(2001,2001,[event,event],2),true);
  assert.equal(canStopBoth(2001,1,[symbol(2000),symbol(1000)],0),false);
});
test("two live swings take priority over loading DON!! onto one attacker against a single premium Counter",async()=>{
  const {splitCounterPressure}=await import("../opai-counter-count.mjs");
  const a={instanceId:"a",power:5000},b={instanceId:"b",power:5000},e={instanceId:"enemy",power:5000};
  const actions=[a,b].flatMap(c=>[{command:{type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:e.instanceId}},
    {command:{type:"ATTACH_DON",targetInstanceId:c.instanceId}}]);
  const v={self:{leader:a,board:[b],activeDon:2},opponent:{leader:e,lifeCount:0,activeDon:0},legalActions:actions};
  const plan=splitCounterPressure(v,[{counter:2000}],()=>null,()=>0);
  assert.equal(plan.action,actions[0]);assert.match(plan.goal,/\+1000 and \+1000/);
});
