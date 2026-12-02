import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {externalAuditDeals} from "../scripts/neural-game-archives.mjs";
import {rubric} from "../scripts/neural-scorecard-metrics.mjs";
import {controllerKind} from "../game-training.mjs";
const read=f=>JSON.parse(readFileSync(f));

test("the public version graph covers every scorecard measurement and matches recorded live and fixed-exam evidence",()=>{
 const d=read("public/opai-version-history.json"), vs=new Map(d.versions.map(v=>[v.sha,v]));
 assert.equal(vs.size,d.versions.length);assert(vs.size>=200);
 for(const [k] of rubric)assert(k==="coverage"?d.metrics["sc-coverage-late"]:d.metrics["sc-"+k]);
 for(const v of vs.values()){
   assert(v.aliases.length);assert.equal(v.values.agreement[1],d.exam.length);
   for(const [k,[value,n]] of Object.entries(v.values))assert(d.metrics[k]&&Number.isFinite(value)&&n>0);
 }
 const report=read("data/neural/localopaimodelv0/catalog-20261201/summary.json");
 for(const k of ["before","after","final"]){
   const m=report.replayLessons[k];assert(Math.abs(vs.get(m.modelSha256).values.agreement[0]-m.gameWeightedAccuracy)<1e-7);
 }
 const featured=vs.get(d.featured),live=featured.games.filter(g=>g.opponent==="Astra Medium");
 assert(live.length>=2);
 assert.equal(featured.values["Astra Medium-wins"][1],live.length);
 assert(Math.abs(featured.values["Astra Medium-wins"][0]-live.filter(g=>g.won).length/live.length)<1e-7);
 assert.equal(controllerKind("localopaienginev0"),"programmed");
});

test("paired DeepSeek mirrors remain together and every leader has a held-out deal",()=>{
 const s=read("data/training/deepseek-flash-30-20261201/schedule.json"),held=externalAuditDeals(s.games);
 assert.equal(controllerKind(s.model),"deepseek-flash");assert.equal(held.size,3);
 const games=s.games.filter(g=>held.has(g.seed));assert.equal(games.length,6);
 assert.equal(new Set(games.map(g=>g.leader)).size,3);
 const train=new Set(s.games.filter(g=>!held.has(g.seed)).map(g=>g.seed));
 assert.equal(train.size,12);assert(!games.some(g=>train.has(g.seed)));
 assert.deepEqual(externalAuditDeals(s.games.slice().reverse()),held);
});

test("spectator replay shows the committed terminal board without hands, menus or private strategy",t=>{
 const output=mkdtempSync(join(tmpdir(),"opai-view-"));t.after(()=>rmSync(output,{recursive:true,force:true}));
 const series="catalog-astra-medium-three",results=read("data/training/"+series+"/results.json");
 execFileSync(process.execPath,["scripts/benchmark-spectator.mjs",series,"--once"],{env:{...process.env,OPAI_SPECTATOR_DIR:output}});
 for(const g of results.games){
   const frame=read(join(output,series,g.game+".json"));assert.equal(frame.revision,g.actions);assert.equal(frame.winner,g.winnerSeat);
   assert.equal(frame.log.at(-1).revision,g.actions);
   for(const p of Object.values(frame.players)){
     assert.equal(typeof p.hand,"number");assert.equal(typeof p.life,"number");assert.equal(typeof p.deck,"number");
     assert(p.leader.name&&!p.handIds&&!p.drawOrder);
   }
   const replay=read(join(output,series,g.game+".replay.json"));
   assert.equal(frame.replayAvailable,true);
   assert.equal(replay.frames.length,g.actions+1);
   assert.equal(replay.frames[0].action,null);
   assert.equal(replay.frames.at(-1).winner,frame.winner);
   assert(replay.frames.some(f=>f.action?.action.startsWith("plays ")));
   assert(replay.frames.some(f=>f.action?.action.startsWith("counters with ")));
   for(const [index,state] of replay.frames.entries()){
     assert.equal(state.revision,index);
     if(index)assert.equal(state.action.revision,index);
     for(const seat of ["p1","p2"]){
       const board=replay.boards[state[seat]];
       assert.equal(typeof board.hand,"number");assert.equal(typeof board.deck,"number");assert.equal(typeof board.life,"number");
       if(index===g.actions)assert.deepEqual(board,frame.players[seat]);
     }
   }
   const serialized=JSON.stringify([frame,replay]);for(const k of ["legalActions","shortTerm","longTerm","promptId","selectedInstanceIds"])assert(!serialized.includes('"'+k+'"'));
 }
});
