import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {batchConfig,runRound} from "../developer-batch.mjs";
const decks=JSON.parse(readFileSync(new URL("../public/preloaded-decks.json",import.meta.url)));
const seat=(i,v)=>({...decks[i],version:"Opai20261128v6."+v});
const input={format:"1v1",rounds:2,seed:"batch-repro",first:"alternate",seats:[seat(0,0),seat(1,2)]};
test("developer rounds reproduce all actions and report the correct seat, version, start and final board",async()=>{
  const cfg=batchConfig(input),actions=[],copy=[];
  const a=await runRound(cfg,1,e=>actions.push(e)),b=await runRound(cfg,1,e=>copy.push(e));
  assert.deepEqual(a,b);assert.deepEqual(actions,copy);
  assert.equal(a.moves,actions.length);assert.equal(a.tables[0].first,"p1");
  assert.equal((await runRound(cfg,2,()=>{})).tables[0].first,"p2");
  for(const [i,row] of actions.entries()){
    assert.equal(row.revision,i);assert.equal(row.version,cfg.seats[row.actor==="p1"?0:1].version);
    assert.ok(row.command.type && row.reason && row.shortTerm && row.longTerm);
  }
});
test("developer team rounds validate team colors and record both tables",async()=>{
  const seats=[seat(0,0),seat(0,1),seat(1,1),seat(1,0)];
  const cfg=batchConfig({...input,format:"2v2",ruleset:"store",first:"coin",seats}),actions=[];
  const r=await runRound(cfg,1,e=>actions.push(e));
  assert.equal(r.tables.length,2);assert.ok(r.score.A+r.score.B===5);
  assert.deepEqual(new Set(actions.map(e=>e.actor)),new Set(["A1","B1","A2","B2"]));
  assert.throws(()=>batchConfig({...cfg,seats:[seats[0],seats[1],seats[0],seats[3]]}));
  assert.throws(()=>batchConfig({...input,rounds:101}));
  assert.throws(()=>batchConfig({...input,seats:[{...seats[0],version:"unknown"},seats[1]]}));
});
test("Astra uses the model adapter with the deck briefing and records each selected action and rationale",async()=>{
  const name="gpt-6.2-astra",s={...input,seats:[{...input.seats[0],version:name},input.seats[1]]};
  assert.throws(()=>batchConfig(s,false));
  const cfg=batchConfig(s,true),log=[];let prepared=0,decisions=0;
  const result=await runRound(cfg,1,e=>log.push(e),{
    async prepare(model,ctx){assert.equal(model,name);assert.ok(ctx.cards && ctx.decks.p1 && ctx.decks.p2);prepared++;return "fixture strategy";},
    async choose(model,v,ctx){
      assert.equal(ctx.plan,"fixture strategy");decisions++;
      const move=v.legalActions.find(a=>["ADVANCE_PHASE","PASS"].includes(a.command.type))??v.legalActions[0];
      return {actionId:move.actionId,reason:"fixture reason",shortTerm:"fixture immediate",longTerm:"fixture long"};
    }
  });
  assert.ok(result.winner);assert.equal(prepared,1);assert.ok(decisions>0);
  assert.equal(log.filter(e=>e.version===name && e.reason==="fixture reason").length,decisions);
});
test("developer observer notes preserve the complete local command sequence",async()=>{
  const plain=[],watched=[];
  const cfg=batchConfig({...input,seats:[{...input.seats[0],observer:"gpt-6.2-astra"},input.seats[1]]});
  await runRound(batchConfig(input),1,e=>plain.push(e));
  await runRound(cfg,1,e=>watched.push(e),{observe:async({view,played})=>{
    assert.ok(view.legalActions[played]);
    return {revision:view.revision,played,recommended:(played+1)%view.legalActions.length,note:"Compare the alternative."};
  }});
  assert.deepEqual(plain.map(e=>e.command),watched.map(e=>e.command));
  assert.ok(watched.some(e=>e.observerNote));
  for(const e of watched)assert.equal(Boolean(e.observerNote),e.actor==="p1" && e.options>1);
});
