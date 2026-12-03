import assert from "node:assert/strict";
import test from "node:test";
import {mkdir, mkdtemp, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {trainingStatusReader} from "../dual-training-status.mjs";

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
