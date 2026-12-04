import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {gzipSync,gunzipSync,inflateRawSync,zstdDecompressSync} from "node:zlib";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createCatalogMatch} from "../catalog-game.mjs";
import {createBuddyMatch,supportsBuddyCard} from "../buddy-match.mjs";
import {eligibleForLeader} from "../deck-box.mjs";
import {encodeDecision,catalogEncoder} from "../neural-features.mjs";
import {encodeHistoryDecision,newPublicHistory,rememberPublicAction} from "../history-features.mjs";
import {trainingPool,readFrozenPool,createRolloutService} from "../scripts/dual-history-rollout.mjs";
import {verifyHistoryGame} from "../scripts/verify-history-game.mjs";

const catalog=JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
function firstView() {
  const pool=trainingPool("duel");
  return createCatalogMatch(pool.decks[0],pool.decks[1],"public-encoder").observe(false,true);
}
test("the history extension preserves the inherited duel features and includes current field statuses",()=>{
  const v=firstView(),history=newPublicHistory();
  const prior=encodeHistoryDecision(v,history,false);
  const compressed=encodeHistoryDecision(v,history,"deflate");
  assert.equal(compressed.codec,"deflate-f32-v1");
  const binary=encodeHistoryDecision(v,history,"binary");
  assert.ok(Buffer.isBuffer(binary.rawFeatures));
  assert.deepEqual(binary.rawFeatures,inflateRawSync(Buffer.from(compressed.features,"base64")));
  assert.deepEqual(inflateRawSync(Buffer.from(compressed.features,"base64")),
    Buffer.concat([prior.base,prior.context,prior.options].map(a=>Buffer.from(a.buffer,a.byteOffset,a.byteLength))));
  for(const wire of ["zstd","zstd1","zstd5"]) {
    const packet=encodeHistoryDecision(v,history,wire);
    assert.equal(packet.codec,"zstd-f32-v1");
    assert.deepEqual(zstdDecompressSync(Buffer.from(packet.features,"base64")),inflateRawSync(Buffer.from(compressed.features,"base64")));
  }
  assert.deepEqual(prior.base,Float32Array.from(encodeDecision(v,{},catalogEncoder).flat()));
  assert.equal(prior.options.length,v.legalActions.length*48);
  assert.deepEqual(prior.context.slice(96),new Float32Array(160));
  v.self.leader.statuses.push({source:"Fixture",duration:"THIS_TURN",effects:["MODIFY_POWER -1000"]});
  v.self.leader.effectsNegated=true;
  const after=encodeHistoryDecision(v,history,false);
  assert.notDeepEqual(after.context.slice(0,84),prior.context.slice(0,84));
  assert.deepEqual(after.context.slice(84),prior.context.slice(84));
});
test("previous actions preserve order, actor and older counts; secret opposing cards and search order cannot change features",()=>{
  const v=firstView(),h1=newPublicHistory(),h2=newPublicHistory();
  const p1={...v,activePlayer:"p1"},p2={...v,activePlayer:"p2"};
  const a={type:"PASS"},b={type:"ATTACH_DON",count:2,targetInstanceId:v.self.leader.instanceId};
  rememberPublicAction(h1,p1,a);rememberPublicAction(h1,p2,b);
  rememberPublicAction(h2,p2,b);rememberPublicAction(h2,p1,a);
  const e1=encodeHistoryDecision(v,h1,false),e2=encodeHistoryDecision(v,h2,false);
  assert.deepEqual(e1.context.slice(84,96),e2.context.slice(84,96));
  assert.notDeepEqual(e1.context.slice(96),e2.context.slice(96));
  const secret=structuredClone(v);
  secret.opponent.hand=[{instanceId:"never-readable",cardNumber:"OP01-001"}];
  secret.opponent.life=[{cardNumber:"OP05-119"}];
  secret.opponent.deck=[{cardNumber:"OP08-043"}];
  assert.deepEqual(encodeHistoryDecision(secret,h1,false),e1);
  const x=newPublicHistory(),y=newPublicHistory();
  rememberPublicAction(x,v,{type:"ARRANGE_TOP_CARDS",orderedInstanceIds:["hidden-A","hidden-B"]});
  rememberPublicAction(y,v,{type:"ARRANGE_TOP_CARDS",orderedInstanceIds:["hidden-B","hidden-A"]});
  assert.deepEqual(encodeHistoryDecision(v,x,false),encodeHistoryDecision(v,y,false));
  for(let i=0;i<18;i++)rememberPublicAction(h1,i%2?p1:p2,a);
  assert.equal(h1.recent.length,16);assert.equal(h1.length,20);
});
test("published training pools cover every local duel identity and every Buddy identity reachable with a supported Leader",()=>{
  const duel=trainingPool("duel"),buddy=trainingPool("buddy");
  assert.equal(duel.cards,Object.keys(catalog).length);
  const playable=new Set(buddy.decks.flatMap(d=>[d.leader,...Object.keys(d.cards)]));
  const leaders=[...new Set(buddy.decks.map(d=>d.leader))];
  assert.equal(buddy.leaders,4);
  for(const card of Object.values(catalog)){
    if(supportsBuddyCard(card.id) && (leaders.includes(card.id)||leaders.some(id=>eligibleForLeader(id,card,catalog))))assert(playable.has(card.id),card.id);
  }
  assert(buddy.decks.every(d=>[d.leader,...Object.keys(d.cards)].every(supportsBuddyCard)));
  assert.equal(buddy.poolHash,trainingPool("buddy").poolHash);
});
test("frozen manifests reproduce exact deck and card order across workers and reject a changed list",t=>{
  const dir=mkdtempSync(join(tmpdir(),"opai-history-pool-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const filename=join(dir,"buddy-pool.json.gz"),source=trainingPool("buddy");
  const saved=structuredClone(source);
  saved.decks[0].cards=Object.fromEntries(Object.entries(saved.decks[0].cards).reverse());
  writeFileSync(filename,gzipSync(JSON.stringify(saved)));
  const prior=process.env.OPAI_HISTORY_POOL_DIR;
  process.env.OPAI_HISTORY_POOL_DIR=dir;
  try {
    const frozen=trainingPool("buddy");
    assert.equal(frozen.poolHash,source.poolHash);
    assert.deepEqual(Object.keys(frozen.decks[0].cards),Object.keys(source.decks[0].cards));
    const legacy=structuredClone(saved);
    delete legacy.deckOrderVersion;delete legacy.deckOrderHash;
    writeFileSync(filename,gzipSync(JSON.stringify(legacy)));
    const old=readFrozenPool(filename,"buddy");
    assert.equal(old.deckOrderVersion,"recorded-object-order-v0");
    assert.deepEqual(Object.keys(old.decks[0].cards),Object.keys(legacy.decks[0].cards));
    assert.notEqual(old.deckOrderHash,frozen.deckOrderHash);
    const changed=structuredClone(saved);
    changed.decks[0].cards[Object.keys(changed.decks[0].cards)[0]]++;
    writeFileSync(filename,gzipSync(JSON.stringify(changed)));
    assert.throws(()=>readFrozenPool(filename,"buddy"),/altered/);
  } finally {
    if(prior===undefined)delete process.env.OPAI_HISTORY_POOL_DIR;else process.env.OPAI_HISTORY_POOL_DIR=prior;
  }
});
for(const format of ["duel","buddy"])test(format+" self-play archives an entire legal game, including forced actions, and can reproduce it",()=>{
  const service=createRolloutService({wire:""}),pool=trainingPool(format),deckIndices=format==="duel"?[0,1]:[0,1,2,3];
  const setup={id:"first",seed:"history-selfplay-replay",deckIndices,first:format==="duel"?"p2":"B1"};
  let result=service.handle({op:"start",format,games:[setup]});
  assert.deepEqual(result.failed,[]);
  let seed=2303,moves=0;
  while(result.views.length) {
    const v=result.views[0];
    assert(v.actions>1);assert.equal(Buffer.from(v.base,"base64").length,4*v.actions*272);
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const index=Math.floor(seed/4294967296*v.actions);
    result=service.handle({op:"step",choices:[{id:setup.id,index,revision:v.revision}]});
    assert.deepEqual(result.failed,[]);assert(++moves<2400);
  }
  const completed=result.done[0],decks=deckIndices.map(i=>pool.decks[i]);
  const independent=format==="duel"?createCatalogMatch(...decks,setup.seed,"coin",4,false,setup.first):createBuddyMatch(decks,setup.seed,setup.first);
  let view=independent.observe();
  for(const entry of completed.trace) {
    assert.equal(view.activePlayer,entry.seat);assert.equal(view.revision,entry.revision);
    assert.deepEqual(view.legalActions[entry.choice].command,entry.command);
    view=independent.command(view.revision,entry.command)??independent.observe();
  }
  assert.equal(view.winner.replace(/^Team /,""),completed.winner);
  assert.equal(completed.trace.length,completed.moves);
  assert(completed.moves>moves);
});

test("a progressing Buddy arena deal can resolve after 3,204 actions without an artificial loss",()=>{
  const fixture=JSON.parse(readFileSync(new URL("./fixtures/buddy-long-arena.json",import.meta.url)));
  const pool=trainingPool("buddy"), indices=fixture.deckIds.map(id=>pool.decks.findIndex(d=>d.id===id));
  assert(indices.every(i=>i>=0));
  const game={id:"long",seed:fixture.seed,first:fixture.first,deckIndices:indices};
  const picks=gunzipSync(Buffer.from(fixture.choices,"base64"));
  let offset=0;
  const service=createRolloutService();
  let result=service.handle({op:"start",format:"buddy",games:[game]});
  while(result.views.length) {
    const index=picks.readUInt16LE(offset);offset+=2;
    result=service.handle({op:"step",choices:[{id:game.id,index}]});
    assert.equal(result.failed.length,0);
  }
  const done=result.done[0],hash=createHash("sha256")
    .update(JSON.stringify(done.trace.map(e=>[e.revision,e.seat,e.phase,e.turn,e.command]))).digest("hex");
  assert.equal(hash,fixture.traceHash);
  assert.deepEqual([done.moves,done.turn,done.winner,offset],[3204,170,"A",picks.length]);
  assert.equal(done.trace[2400].phase,"COUNTER_STEP");
  assert.equal(done.trace[2401].phase,"MAIN");
  const guard=createRolloutService({maxBuddyMovesPerTurn:2});
  let stopped=guard.handle({op:"start",format:"buddy",games:[game]});
  for(let i=0;stopped.views.length;i++)
    stopped=guard.handle({op:"step",choices:[{id:game.id,index:picks.readUInt16LE(i*2)}]});
  assert.equal(stopped.done.length,0);
  assert.match(stopped.failed[0].reason,/turn handoff/);
  assert.equal(stopped.failed[0].trace.length,2);
});

function useDuelFixture(t,f) {
  const dir=mkdtempSync(join(tmpdir(),"opai-frozen-deal-")),old=process.env.OPAI_HISTORY_POOL_DIR;
  process.env.OPAI_HISTORY_POOL_DIR=dir;
  t.after(()=>{
    if(old===undefined)delete process.env.OPAI_HISTORY_POOL_DIR;else process.env.OPAI_HISTORY_POOL_DIR=old;
    rmSync(dir,{recursive:true,force:true});
  });
  const manifest={format:"duel",poolHash:createHash("sha256").update(f.decks.map(d=>d.id).join("\n")).digest("hex"),
    rulesVersion:"catalog-20261203.1",encoder:"opai-public-history-20261203.1",decks:f.decks};
  writeFileSync(join(dir,"duel-pool.json.gz"),gzipSync(JSON.stringify(manifest)));
  return trainingPool("duel");
}

function playFixtureChoices(f,version,choices) {
  const service=createRolloutService(),setup={id:"regression",seed:f.seed,first:f.first,deckIndices:[0,1]},decisions=[];
  let response=service.handle({op:"start",format:"duel",...(version?{policyMenuVersion:version}:{}),games:[setup]});
  for(const index of choices) {
    const view=response.views[0];
    decisions.push({...view,index});
    response=service.handle({op:"step",choices:[{id:setup.id,index,revision:view.revision}]});
    assert.deepEqual(response.failed,[]);
  }
  return {...response.done[0],decisions};
}

test("Smoker's first DON!! activation stays legal and a blocked repeat cannot stall neural self-play",t=>{
  const f=JSON.parse(readFileSync(new URL("./fixtures/duel-smoker-arena.json",import.meta.url))),pool=useDuelFixture(t,f);
  for(const version of [1,0]) {
    const game=playFixtureChoices(f,version,version?f.correctedChoices:f.legacyChoices),decisions=game.decisions;
    assert.equal(game.policyMenuVersion??0,version);
    assert.equal(game.moves,version?107:104);
    assert.equal(game.turn,11);assert.equal(game.winner,"p1");
    assert.equal(createHash("sha256").update(JSON.stringify(game.trace)).digest("hex"),
      version?f.correctedTraceSHA256:f.legacyTraceSHA256);
    assert.equal(verifyHistoryGame(pool,{...game,decisions}).decisions,decisions.length);
    if(version) {
      assert.equal(game.trace[73].command.effectId,"activate_set_don_active_then_prohibit");
      assert.equal(game.trace[74].command.choiceId,"choose-value:1");
      assert.deepEqual([game.trace[80].choice,game.trace[80].legal,game.trace[80].policyMenu,game.trace[80].command.type],
        [4,5,{choice:3,legal:4},"ADVANCE_PHASE"]);
      const bad=structuredClone(game);
      bad.trace[80].policyMenu.choice=0;
      assert.throws(()=>verifyHistoryGame(pool,{...bad,decisions}),/policy menu diverged/);
    }
  }
});

test("both assignments of the Bird Neptunian arena deal terminate and replay with the exact v2 training inputs",t=>{
  const f=JSON.parse(readFileSync(new URL("./fixtures/duel-bird-arena.json",import.meta.url))),pool=useDuelFixture(t,f);
  for(const half of f.halves) {
    const g=playFixtureChoices(f,2,half.choices);
    assert.deepEqual([g.policyMenuVersion,g.winner,g.turn,g.moves],[2,"p1",9,half.moves]);
    assert.equal(createHash("sha256").update(JSON.stringify(g.trace)).digest("hex"),half.hash);
    assert.equal(verifyHistoryGame(pool,g).decisions,g.decisions.length);
    const first=g.trace.find(e=>e.command.effectId==="activate_set_don_active");
    assert.equal(g.trace[first.revision+1].command.choiceId,"choose-value:1");
    assert.equal(g.trace[first.revision+3].command.type,"ADVANCE_PHASE");
    assert.deepEqual(g.trace[first.revision+3].policyMenu,{legal:4,choice:3});
  }
});
