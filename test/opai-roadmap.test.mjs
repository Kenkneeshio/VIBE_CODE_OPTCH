import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {recordedPosition} from "../scripts/opai-recorded-position.mjs";
import {compareBranches} from "../scripts/compare-opai-branches.mjs";
import {hydrate,createCatalogRulesFixture as createCatalogMatch} from "../catalog-game.mjs";
import {planNextDraw} from "../opai-next-draw.mjs";

test("goals 1 and 2: restore Franky's last Main decision and evaluate each choice independently",()=>{
  const f=recordedPosition(),snapshot=JSON.stringify(f.snapshot);
  const commands=hydrate(f.snapshot).observe().legalActions.map(a=>a.command);
  assert.equal(f.snapshot.revision,114);
  assert.deepEqual(commands.map(c=>c.effectId??c.type),["activate_play_stage","activate_set_straw_hat_active","ADVANCE_PHASE"]);
  assert.ok(commands.some(c=>JSON.stringify(c)===JSON.stringify(f.recorded)));
  const forward=compareBranches(f.snapshot,commands);
  assert.deepEqual(compareBranches(f.snapshot,[...commands].reverse()).reverse(),forward);
  assert.equal(JSON.stringify(f.snapshot),snapshot);
});

test("goal 15: revealed order controls the next draw from a restored match",()=>{
  const deck={leader:"OP01-060",cards:{"OP01-073":25,"OP01-012":15,"OP01-070":10}};
  const game=createCatalogMatch(deck,deck,"draw-order-fixture");
  game.bot();game.bot();
  const snap=game.snapshot(),p=snap.state.players[0];
  // Arrange an expensive attacker before a playable Counter in the reveal.
  const reveal=["OP01-070","OP01-012","OP01-073","OP01-073","OP01-012"].map(
    id=>p.deck.splice(p.deck.findIndex(c=>c.cardId===id),1)[0]);
  p.deck.unshift(...reveal);
  p.donCostArea.push(...p.donDeck.splice(0,3));
  const m=hydrate(snap),source=p.hand.find(c=>c.cardId==="OP01-073");
  m.command(snap.revision,{type:"PLAY_CARD",cardInstanceId:source.instanceId});
  const v=m.observe(),top=v.legalActions.find(a=>a.command.destination==="top").command;
  const catalog=JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
  const order=planNextDraw(v,top,catalog);
  assert.ok(order);
  assert.notEqual(order.orderedInstanceIds[0],top.orderedInstanceIds[0]);
  const first=order.orderedInstanceIds[0];
  const other=order.orderedInstanceIds.find(id=>v.prompt.cards.find(c=>c.instanceId===id).cardId!==v.prompt.cards.find(c=>c.instanceId===first).cardId);
  assert.ok(other);
  for(const id of [first,other]){
    const branch=hydrate(structuredClone(m.snapshot()));
    branch.command(v.revision,{...order,orderedInstanceIds:[id,...order.orderedInstanceIds.filter(x=>x!==id)]});
    for(let i=0;i<2;i++)branch.command(branch.observe().revision,{type:"ADVANCE_PHASE"});
    assert.equal(branch.observe().self.hand.at(-1).cardNumber,v.prompt.cards.find(c=>c.instanceId===id).cardId);
  }
});
test("goal 34: an outgoing Character attacks first only when it can reach the enemy Leader",async()=>{
  const {attackBeforeReplacement}=await import("../opai-pressure-plan.mjs");
  const deck={leader:"OP01-001",cards:{"OP01-012":50}};
  const m=createCatalogMatch(deck,deck,"replacement-sequence");
  m.bot();m.bot();
  const snap=m.snapshot(),p=snap.state.players[0];
  snap.state.turn.number=5;
  for(let i=0;i<5;i++)p.characters[i]={...p.deck.shift(),zone:"CHARACTER",turnPlayed:1};
  p.donCostArea.push(...p.donDeck.splice(0,4));
  const branch=hydrate(snap),act=c=>branch.command(branch.observe().revision,c);
  act({type:"ATTACH_DON",count:1,targetInstanceId:p.characters[2].instanceId});
  const v=branch.observe(),replace=v.legalActions.find(a=>a.command.type==="PLAY_CARD" && a.command.position===2).command;
  assert.equal(attackBeforeReplacement(v,{...replace,position:0}),undefined);
  const attack=attackBeforeReplacement(v,replace).action.command;
  act(attack);
  assert.equal(branch.snapshot().state.turn.battle.attackerInstanceId,p.characters[2].instanceId);
});
test("goal 5: permuting the hidden opposing hand preserves the deterministic command",()=>{
  const {snapshot}=recordedPosition(),other=structuredClone(snapshot);
  const hand=other.state.players[0].hand;
  assert.ok(hand.length>=2);
  hand.reverse();
  const moves=[snapshot,other].map(s=>{
    const branch=hydrate(s);
    branch.bot(true,undefined,true);
    return branch.trace.at(-1);
  });
  assert.deepEqual(moves[0],moves[1]);
});
test("goals 31 and 32: count funded attacks and price each exact Counter threshold",async()=>{
  const {planPressure}=await import("../opai-pressure-plan.mjs");
  const self={leader:{instanceId:"a",power:7000},board:[{instanceId:"b",power:4000}],activeDon:1};
  const enemy={instanceId:"enemy",power:5000};
  const legalActions=[self.leader,...self.board].flatMap(c=>[
    {command:{type:"DECLARE_ATTACK",attackerInstanceId:c.instanceId,targetInstanceId:"enemy"}},
    {command:{type:"ATTACH_DON",targetInstanceId:c.instanceId}}
  ]);
  const view={self,opponent:{leader:enemy,lifeCount:1},legalActions};
  const plan=planPressure(view,legalActions[0].command);
  assert.deepEqual(plan.attacks,[{attacker:"a",power:7000,counterNeeded:3000},{attacker:"b",power:5000,counterNeeded:1000}]);
  const fewer=planPressure({...view,self:{...self,activeDon:0}},legalActions[0].command);
  assert.equal(fewer.attacks.length,1);
});
test("goal 62: equal-cost opening hands can merit opposite mulligan decisions",async()=>{
  const {openingDecision}=await import("../opai-opening.mjs");
  const c=cost=>({cost,counter:0,cardNumber:"C"});
  const v={activePlayer:"p1",turnPlayer:"p1",prompt:{effectDescription:"PREGAME_MULLIGAN"},
    self:{leader:{cardNumber:"L"},hand:[1,2,6,6,5].map(c)},
    legalActions:["KEEP","REDRAW"].map(choiceId=>({command:{type:"PLAYER_CHOICE",choiceId}}))};
  const pick=()=>openingDecision(v,{C:{kind:"CHARACTER"}},[]).action.command.choiceId;
  assert.equal(pick(),"KEEP");
  v.self.hand=[4,4,4,4,4].map(c);
  assert.equal(pick(),"REDRAW");
});
test("goal 4: distinguish an unlisted legal slot, a low-ranked play and an illegal slot",async()=>{
  const {diagnoseBranch}=await import("../scripts/compare-opai-branches.mjs");
  const d={leader:"OP01-001",cards:{"OP01-012":50}},m=createCatalogMatch(d,d,"slots");
  m.bot();m.bot();
  const snap=m.snapshot(),p=snap.state.players[0];
  p.donCostArea.push(...p.donDeck.splice(0,3));
  const v=hydrate(snap).observe(),listed=v.legalActions.find(a=>a.command.type==="PLAY_CARD").command;
  const alternate={...listed,position:2};
  assert.equal(diagnoseBranch(snap,alternate,[]).status,"legal-not-generated");
  assert.deepEqual(diagnoseBranch(snap,listed,[alternate,listed]),{status:"scored",rank:2});
  assert.equal(diagnoseBranch(snap,listed,[]).status,"pruned");
  assert.equal(diagnoseBranch(snap,{...listed,position:6},[]).status,"illegal");
});
test("goals 7 and 10: forced moves stay in the archive and held-out matchups cannot leak across seats",async()=>{
  const {matchupFold,supervisedChoice}=await import("../scripts/opai-training-split.mjs");
  const forced={source:"gpt-6.2-astra",index:0,view:{legalActions:[{command:{type:"PASS"}}]}};
  assert.equal(supervisedChoice(forced),false);
  assert.equal(forced.view.legalActions.length,1);
  const actual={...forced,view:{legalActions:[1,2]}};
  assert.equal(supervisedChoice(actual),true);
  assert.equal(supervisedChoice({...actual,index:-1}),false);
  for(const leader of ["OP01-001","OP18-021","ST01-001"]){
    const holdout=matchupFold(leader,"OP18-060");
    assert.equal(matchupFold("OP18-060",leader),holdout);
  }
});
test("goals 8 and 41: either equivalent Counter works, a tie hits, and another +1000 stops damage",()=>{
  const d={leader:"ST01-001",cards:{"OP01-012":50}},m=createCatalogMatch(d,d,"counter-floor");
  m.bot();m.bot();
  const s=m.snapshot();s.state.turn.number=5;
  const [attacker,defender]=s.state.players;
  attacker.donCostArea.push(...attacker.donDeck.splice(0,2));
  const match=hydrate(s),act=(branch,cmd)=>branch.command(branch.observe().revision,cmd);
  act(match,{type:"ATTACH_DON",count:2,targetInstanceId:attacker.leader.instanceId});
  act(match,{type:"DECLARE_ATTACK",attackerInstanceId:attacker.leader.instanceId,targetInstanceId:defender.leader.instanceId});
  act(match,{type:"PASS"});
  const defense=match.snapshot();
  for(const [count,reverse,damage] of [[2,false,1],[3,false,0],[3,true,0]]){
    const branch=hydrate(structuredClone(defense)),start=branch.observe();
    const counters=start.legalActions.filter(a=>a.command.type==="USE_COUNTER" && a.command.counterTargetInstanceId===defender.leader.instanceId);
    for(const a of (reverse?counters.reverse():counters).slice(0,count))act(branch,a.command);
    act(branch,{type:"PASS"});
    assert.equal(branch.snapshot().state.players[1].life.length,defender.life.length-damage);
  }
});
test("goal 60: all 37 lists account for every distinct identity and missing combo partners",async()=>{
  const {catalogDeck}=await import("../catalog-game.mjs"),{readDeck}=await import("../deck-box.mjs");
  const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
  const report=load("data/training/opai-deck-strategy-coverage.json");
  const lists=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
  const cards=load("data/cards.json"),ids=new Set(Object.keys(cards)),prints=load("data/oppp-print-codes.json");
  assert.equal(report.length,37);
  lists.forEach((list,i)=>{
    const deck=catalogDeck(readDeck(list.text,cards,prints,ids)),r=report[i];
    const members=[deck.leader,...Object.keys(deck.cards)].sort();
    assert.deepEqual([...r.specialist,...r.generic,...r.unprofiled].sort(),members);
    for(const goal of r.goals)assert.deepEqual(goal.missing,goal.partners.filter(id=>!members.includes(id)));
  });
  assert.ok(report.some(r=>r.unprofiled.includes(r.leader)));
});
test("goals 21 and 27: a bounded recorded-turn search finds the same legal ranked lines after restore",async()=>{
  const {searchRecordedTurn}=await import("../scripts/compare-opai-branches.mjs");
  const deck={leader:"ST01-001",cards:{"OP01-012":50}};
  const m=createCatalogMatch(deck,deck,"turn-search");m.bot();m.bot();
  const s=m.snapshot();s.state.turn.number=5;
  const result=searchRecordedTurn(s,{budget:20,depth:3});
  assert.ok(result.nodes<=20);
  assert.deepEqual(searchRecordedTurn(JSON.parse(JSON.stringify(s)),{budget:20,depth:3}),result);
  const fork=hydrate(structuredClone(s)),line=result.lines[0];
  assert.deepEqual(line.path.map(c=>c.type),["ATTACH_DON","DECLARE_ATTACK"]);
  for(const c of line.path)fork.command(fork.observe().revision,c);
  assert.equal(line.attackMargin,1000);
  const small=searchRecordedTurn(s,{budget:1,depth:3});
  assert.equal(small.nodes,1);assert.equal(small.lines.length,1);
});
test("versioned releases have a canonical OPAI label and alternate arts produce the same deterministic line",async()=>{
  const {localAIVersion,catalogDeck}=await import("../catalog-game.mjs"),{readDeck}=await import("../deck-box.mjs");
  assert.match(localAIVersion,/^Opai\d{8}v\d+\.\d+$/);
  const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
  const entry=load("public/preloaded-decks.json")[0],cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json");
  const parse=text=>readDeck(text,cards,prints,new Set(Object.keys(cards)));
  const alt=parse(entry.text),base=parse(entry.text.replace(/AA\d*/g,""));
  assert.notEqual(alt.leaderPrint,base.leaderPrint);
  const duel=text=>{const d=catalogDeck(text),m=createCatalogMatch(d,d,"same-art-line");
    for(let i=0;i<15;i++)m.bot(true,undefined,true);return m.trace;};
  assert.deepEqual(duel(alt),duel(base));
});
test("Koza's Rush and +1000 depend on Vivi when the game tests attack legality",()=>{
  for(const [leader,rush] of [["EB03-001",true],["ST01-001",false]]){
    const d={leader,cards:{"OP18-006":50}},m=createCatalogMatch(d,d,"koza-rush");
    m.bot();m.bot();
    const s=m.snapshot(),p=s.state.players[0];s.state.turn.number=5;
    p.donCostArea.push(...p.donDeck.splice(0,5));
    const b=hydrate(s),v=b.observe(),play=v.legalActions.find(a=>a.command.type==="PLAY_CARD");
    b.command(v.revision,play.command);
    const after=b.observe(),koza=after.self.board[0];
    assert.equal(koza.power,koza.printedPower+(rush?1000:0));
    assert.equal(after.legalActions.some(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===koza.instanceId),rush);
  }
});
test("a visible On Play ability cannot be submitted as Activate Main",async()=>{
  const {cardClassification}=await import("../catalog-game.mjs");
  const id="OP07-111",deck={leader:"OP07-097",cards:{[id]:50}},m=createCatalogMatch(deck,deck,"printed-timing");
  m.bot();m.bot();
  const s=m.snapshot(),p=s.state.players[0],source=p.deck.shift();
  p.characters[0]={...source,zone:"CHARACTER",turnPlayed:0};
  const branch=hydrate(s),effect=cardClassification(id).effectSchema.effects.find(e=>e.trigger.keyword==="ON_PLAY");
  const cmd={type:"ACTIVATE_EFFECT",cardInstanceId:source.instanceId,effectId:effect.id};
  assert.ok(!branch.observe().legalActions.some(a=>a.command.effectId===effect.id));
  assert.throws(()=>branch.command(s.revision,cmd));
  assert.deepEqual(branch.snapshot(),s);
});
test("a restored local match uses its pinned policy version and reproduces the move and reason",async()=>{
  const {savedPolicy}=await import("../opai-policy-archive.mjs");
  const {snapshot}=recordedPosition(),current=JSON.parse(readFileSync(new URL("../data/local-action-policy.json",import.meta.url)));
  snapshot.policyVersion="Opai20261128v6.0";
  assert.equal(savedPolicy(snapshot.policyVersion,current).survival,undefined);
  const branch=hydrate(structuredClone(snapshot)),other=hydrate(JSON.parse(JSON.stringify(branch.snapshot())));
  branch.bot(true,undefined,true);other.bot(true,undefined,true);
  assert.deepEqual(branch.trace.at(-1),other.trace.at(-1));
  assert.equal(other.snapshot().policyVersion,snapshot.policyVersion);
  assert.throws(()=>savedPolicy("../untrusted",current));
});
test("the coin winner chooses opposite seats for odd and even cost curves through the normal bot",()=>{
  for(const [id,expected] of [["OP01-073","FIRST"],["OP01-012","SECOND"]]){
    const d={leader:"OP01-060",cards:{[id]:50}},m=createCatalogMatch(d,d,"curve-coin","coin");
    const before=structuredClone(m.snapshot());m.bot(true,undefined,true);
    assert.equal(m.trace[0].command.choiceId,expected);
    const restored=hydrate(JSON.parse(JSON.stringify(before)));
    restored.bot(true,undefined,true);assert.deepEqual(restored.trace[0],m.trace[0]);
  }
});
test("public Counter estimates account for spent cards and legal Event DON!! costs",async()=>{
  const {possibleCounterCards}=await import("../opai-open-list.mjs");
  const catalog={A:{kind:"CHARACTER",counter:2000},B:{kind:"EVENT",cost:2,effect:"[Counter]"}};
  const list={cards:{A:2,B:2}},v={board:[],trash:[],faceUpLife:[],handCount:4,activeDon:2};
  assert.deepEqual(possibleCounterCards(list,v,catalog),{possibleSymbols:2,possiblePremium:2,possibleEvents:2});
  v.trash=[{cardNumber:"A"},{cardNumber:"A"}];v.activeDon=1;v.hand=[{cardNumber:"A"}];
  assert.deepEqual(possibleCounterCards(list,v,catalog),{possibleSymbols:0,possiblePremium:0,possibleEvents:0});
});
