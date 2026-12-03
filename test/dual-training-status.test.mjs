import assert from "node:assert/strict";
import test from "node:test";
import {mkdir, mkdtemp, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {trainingStatusReader} from "../dual-training-status.mjs";

test("1v1 confirmation tracks games and qualification independently from the trainer's adoption receipt", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"opai-promotion-monitor-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const runId="promotion-fixture", runs=join(dir,"runs"), run=join(runs,runId);
  const monitor=join(dir,"training","dual-history"), name="duel-promotion-confirmation-v1";
  const source=join(run,name), progress=join(source,"confirmation"), adopter=join(run,"duel","adoptions",name);
  await Promise.all([monitor,progress,adopter].map(path=>mkdir(path,{recursive:true})));
  const set=async(path,body)=>{await writeFile(path+".next",JSON.stringify(body));await rename(path+".next",path);};
  await set(join(monitor,"status.json"),{runId,status:"running",storagePath:run});
  const read=trainingStatusReader(dir,runs), result=async()=>(await read()).evaluations.promotion;
  const receiptPath=join(source,"receipt.json"), progressPath=join(progress,"progress.json"), adoptionPath=join(adopter,"result.json");
  const receipt={schema:name,runId,format:"duel",sourceLook:180,qualified:true,games:1536,pairs:768,
    wins:801,losses:735,draws:0,pairedOneSidedP:0.009,checkpointPath:"private",cardIds:["private"]};
  const adoption={schema:"independent-duel-adoption-v1",runId,status:"promoted",promoted:true,
    evidence:{trace:"private"},candidateSha256:"private",note:"private"};
  assert.equal(await result(),undefined);
  await set(progressPath,{status:"running",finishedGames:32,scheduled:1536,source:"private",gamesPerMinute:40});
  assert.deepEqual(await result(),{status:"running",finishedGames:32,scheduled:1536});
  await set(progressPath,{status:"complete",finishedGames:1536,scheduled:1536});
  await set(receiptPath,{...receipt,runId:"stale"});
  assert.deepEqual(await result(),{status:"checking results",finishedGames:1536,scheduled:1536});
  await set(receiptPath,receipt);
  const qualified={status:"complete",finishedGames:1536,scheduled:1536,qualified:true,games:1536,pairs:768,
    wins:801,losses:735,draws:0,pairedOneSidedP:0.009};
  assert.deepEqual(await result(),qualified);
  await set(adoptionPath,{...adoption,runId:"stale"});
  assert.deepEqual(await result(),qualified);
  await set(adoptionPath,{...adoption,status:"superseded",promoted:false});
  assert.deepEqual(await result(),{...qualified,adoption:{status:"superseded",adopted:false}});
  await set(adoptionPath,{...adoption,promoted:false}); // A conflicting status must never report an adoption.
  assert.deepEqual(await result(),qualified);
  await set(adoptionPath,adoption);
  assert.deepEqual(await result(),{...qualified,adoption:{status:"promoted",adopted:true}});
  assert.doesNotMatch(JSON.stringify(await result()),/private|sha256|trace/i);
  await set(receiptPath,{...receipt,qualified:false,pairedOneSidedP:.2});
  await set(adoptionPath,{...adoption,status:"rejected",promoted:false});
  assert.deepEqual(await result(),{...qualified,qualified:false,pairedOneSidedP:.2,adoption:{status:"rejected",adopted:false}});
});

test("independent checks follow their own files and expose only registered aggregate results", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"opai-evaluation-monitor-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const runId="live-fixture", archive=join(dir,"runs"), root=join(archive,runId);
  const folder=join(dir,"training","dual-history"), checks=join(root,"duel-small-gains-v1");
  const first=join(checks,"minute-90"), second=join(checks,"minute-180");
  await Promise.all([folder,first,second].map(path=>mkdir(path,{recursive:true})));
  const current=trainingStatusReader(dir,archive);
  const publish=async (path,data)=>{
    await writeFile(path+".next",JSON.stringify(data));await rename(path+".next",path);
  };
  const path=join(folder,"status.json");
  const base={runId,status:"completed",storagePath:root,updatedAt:"2026-12-03T20:00:00Z"};
  await publish(path,base);
  const looks=[{look:90,status:"pinned",epoch:3,finishedGames:6},{look:180,status:"awaiting epoch"}];
  const publishLooks=rows=>publish(join(checks,"status.json"),{runId,private:"private",looks:[...rows,{look:42,status:"complete",note:"private"}]});
  await publishLooks(looks);
  await publish(join(first,"progress.json"),{status:"running",finishedGames:2,scheduled:1536,trace:["private"]});
  let output=await current();
  assert.deepEqual(output.evaluations,{founder:null,looks:[
    {minutes:90,status:"running",epoch:3,finishedGames:6,scheduled:1536},{minutes:180,status:"awaiting epoch"},
  ]});
  await publish(join(first,"progress.json"),{status:"complete",finishedGames:1536,scheduled:1536,raw:["private"]});
  assert.equal((await current()).evaluations.looks[0].status,"checking results");
  await publish(join(second,"progress.json"),{status:"running",finishedGames:10,scheduled:1536,raw:"private"});
  await publishLooks([{look:90,status:"complete",metrics:{wins:799,losses:737,draws:0,pairs:768,alpha:.025,
    confirmedAtPrespecifiedAlpha:true,challengerOneSidedP:.01,scoreRate:"private",deals:["private"]}},
    {look:180,status:"deadline",epoch:5,finishedGames:12}]);
  const final={runId,complete:true,lanes:{duel:{complete:true,status:"evaluated",gamesPlayed:64,
      metrics:{wins:27,losses:35,draws:2,pairs:32,score:.4375,pairedScore95Bootstrap:[.3,.58],cardIds:["private"]},
      games:[{trace:"private"}],founder:{path:"private"}},
    buddy:{complete:true,status:"identical",gamesPlayed:0,weights:"private"},private:{complete:true,status:"identical"}}};
  await publish(join(root,"final-evaluation.json"),final);
  output=await current();
  assert.deepEqual(output.evaluations.looks[0].metrics,{
    wins:799,losses:737,draws:0,pairs:768,alpha:.025,challengerOneSidedP:.01,confirmed:true});
  assert.equal(output.evaluations.looks[1].status,"deadline");
  assert.equal(output.evaluations.looks[1].finishedGames,12);
  assert.deepEqual(output.evaluations.founder.lanes.duel.metrics,{
    wins:27,losses:35,draws:2,pairs:32,score:.4375,score95:[.3,.58]});
  assert.deepEqual(output.evaluations.founder.lanes.buddy,{status:"identical",gamesPlayed:0});
  assert.doesNotMatch(JSON.stringify(output),/private/);
  await publish(join(root,"final-evaluation.json"),{...final,runId:"another-run"});
  assert.equal((await current()).evaluations.founder,null);
  await publish(path,{...base,storagePath:join(dir,"private")});
  output=await current();
  assert.equal(output.evaluations,undefined);
  assert.equal(output.storagePath,undefined);
});

test("dual-format status follows atomic epoch updates and publishes only monitor fields", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"opai-dual-monitor-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const current=trainingStatusReader(dir);
  assert.equal((await current()).status,"idle");
  const folder=join(dir,"training","dual-history");
  await mkdir(folder,{recursive:true});
  const lane={epoch:1,games:12,champion:"duel-v1",privateReplay:"private",
    learnerVersion:"duel-candidate-2",learnerSteps:80,podCount:2,firstPod:3,
    lastFit:{validationHistoryTV:0.00000034,validationActionStatusTV:0.000012,validationApproxKL:0.0014,privateData:"private"},
    history:[{epoch:1,rate:168,winRate:0.625,promoted:true,podCount:2,validationHistoryTV:0.00000034,playerHand:["private"]}],
    lastGate:{wins:5,losses:3,draws:0,games:8,promoted:true}};
  const status={runId:"fixture",status:"running",hardware:{cpuPercent:71,gpuPercent:56,gpuWatts:89.8,gpuPowerLimitWatts:100.8,unlisted:"private"},
    lanes:{duel:lane,buddy:{games:4,champion:"buddy-v1"}},internalSettings:"private"};
  const publish=async data=>{
    await writeFile(join(folder,"wip"),JSON.stringify(data));await rename(join(folder,"wip"),join(folder,"status.json"));
  };
  await publish(status);
  const a=await current();
  assert.equal(a.lanes.duel.history[0].winRate,0.625);
  assert.equal(a.lanes.duel.lastGate.games,8);
  assert.equal(a.lanes.duel.podCount,2);
  assert.equal(a.lanes.duel.learnerVersion,"duel-candidate-2");
  assert.equal(a.lanes.duel.learnerSteps,80);
  assert.equal(a.lanes.duel.lastFit.validationHistoryTV,0.00000034);
  assert.equal(a.lanes.duel.history[0].podCount,2);
  assert.equal(a.lanes.buddy.champion,"buddy-v1");
  assert.equal(a.hardware.gpuPercent,56);
  assert.equal(a.hardware.gpuPowerLimitWatts,100.8);
  assert.doesNotMatch(JSON.stringify(a),/private/);
  await publish({...status,status:"completed",error:"private"});
  const b=await current();
  assert.equal(b.status,"completed");
  assert.match(b.error,/local run log/);
  assert.doesNotMatch(JSON.stringify(b),/private/);
});
