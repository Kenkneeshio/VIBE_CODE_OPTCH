import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {mkdtemp,rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {legacySeatControllers,tableVisibility} from "../match-visibility.mjs";

test("Buddy and Store retain public seat facts and hide private AI choices in mixed matches",()=>{
  for(const store of [false,true]){
    const players=["A1","B1","A2","B2"].map(seat=>({seat,hand:[seat+" secret"],handCount:1,board:[]}));
    const view={activePlayer:"B2",turnPlayer:"A2",firstPlayer:"B2",phase:"COUNTER_STEP",self:players[3],opponent:players[2],
      ...(store?{activeTable:2}:{players}),playSlots:[{name:"secret"}],prompt:{card:"secret"},promptId:"move",
      legalActions:[{summary:"secret"}],log:[{action:"DECLARE_ATTACK",observerNote:{note:"secret"}}]};
    const users={A1:"human",B1:"builtin",A2:"human",B2:"external"};
    const live=tableVisibility(view,users);
    assert.equal(live.self.seat,"B2");assert.equal(live.opponent.seat,"A2");
    assert.equal(live.turnPlayer,"A2");assert.equal(live.firstPlayer,"B2");assert.equal(live.self.handCount,1);
    assert.deepEqual(live.legalActions,[]);assert.ok(!JSON.stringify(live).includes("secret"));
    assert.deepEqual(live.log,[{action:"DECLARE_ATTACK"}]);
    assert.ok(tableVisibility(view,users,false,true).self.hand);
    assert.deepEqual(tableVisibility(view,{...users,B2:"builtin"},false,true).legalActions,[]);
    assert.ok(tableVisibility(view,{A1:"builtin",B1:"builtin",A2:"builtin",B2:"builtin"}).self.hand);
    assert.ok(tableVisibility({...view,winner:"Team A"},users).self.hand);
  }
});

test("legacy mixed browser seats are recovered from recorded readiness while the API host mode is preserved",()=>{
  const lobby={seats:["p1","p2"]};
  const actions=[{source:"human-browser",action:"start"},{action:"ready",seat:"p1",controller:"human-browser"},
    {action:"ready",seat:"p2",controller:"local-ai"}];
  assert.deepEqual(legacySeatControllers(lobby,actions),{p1:"human",p2:"builtin"});
  assert.equal(legacySeatControllers(lobby,[{source:"api-client",action:"start"},...actions.slice(1)]),undefined);
});

test("catalog HTTP replies and recordings protect a live mixed table, with explicit signed-in developer access",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"opai-visibility-"));
  const email="director@example.test";
  const proc=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,DATABASE_URL:"",STORAGE_MODE:"sqlite",GAME_DATA_DIR:dir,PORT:"0",HOST:"127.0.0.1",GAME_DEVELOPER_OWNER_EMAIL:email},
    stdio:["ignore","pipe","pipe"]});
  t.after(async()=>{if(proc.exitCode===null){const done=once(proc,"exit");proc.kill();await done;} await rm(dir,{recursive:true,force:true});});
  const [line]=await once(proc.stdout,"data"),base=line.toString().match(/http:\/\/[^\s]+/)[0];
  let cookie="";
  async function request(path,body,expected=200){
    const r=await fetch(base+"/api/"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",Cookie:cookie},body:body&&JSON.stringify(body)});
    if(r.headers.has("set-cookie"))cookie=r.headers.get("set-cookie").split(";")[0];
    const v=await r.json();assert.equal(r.status,expected,JSON.stringify(v));return v;
  }
  await request("catalog-match/state?view=developer",undefined,403);
  await request("register",{email,password:"a-long-fixture-password"});
  const {text}=await request("decks/generate",{leader:"ST01-001"});
  let v=await request("catalog-match/start",{one:text,two:text,controllers:["human","builtin"]});
  for(const seat of v.lobby.seats)await request("catalog-match/ready",{revision:v.revision,seat});
  await new Promise(r=>setTimeout(r,2050));
  v=await request("catalog-match/state");
  let sawBotHand=false,sawHumanHand=false;
  for(let i=0;i<25 && !(sawBotHand&&sawHumanHand);i++){
    const dev=await request("catalog-match/state?view=developer");
    if(v.activePlayer==="p2"){
      assert.deepEqual(v.legalActions,[]);assert.equal(v.self.hand,undefined);assert.equal(v.privateDecision,true);
      assert.ok(dev.legalActions.length);
      sawBotHand||=dev.self.hand.length>0;
      await request("catalog-match/act",{revision:v.revision,actionId:dev.legalActions[0].actionId},403);
      v=await request("catalog-match/bot",{revision:v.revision,searchDifficulty:0});
    }else{
      assert.deepEqual(v.self.hand,dev.self.hand);
      sawHumanHand||=v.self.hand.length>0;
      const pick=v.legalActions.find(a=>["KEEP","FIRST"].includes(a.command.choiceId)) ??
        v.legalActions.find(a=>a.command.type==="ADVANCE_PHASE") ?? v.legalActions[0];
      v=await request("catalog-match/act",{revision:v.revision,actionId:pick.actionId});
    }
  }
  assert.ok(sawBotHand&&sawHumanHand);
  const [{id}]=await request("recordings"),route="recordings/"+id;
  const masked=await request(route),raw=await request(route+"?view=developer");
  assert.ok(raw.some(e=>e.entry?.command && e.controller==="local-ai"));
  assert.ok(masked.some(e=>e.entry?.action && e.seat==="p2"));
  assert.ok(masked.every(e=>!e.reason && !e.observerNote && !e.entry?.command && !e.entry?.reason));
  const after=await request("catalog-match/act?view=developer",{revision:v.revision,command:{type:"CONCEDE"}});
  assert.ok(after.winner);
  assert.ok((await request(route)).some(e=>e.entry?.command && e.controller==="local-ai"));
});
