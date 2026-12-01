import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {baseWeights,contextOnly} from "../opai-deck-rubric.mjs";
import {nextWeights} from "../scripts/roger-rubric-history.mjs";
const read=p=>JSON.parse(readFileSync(p));
test("rubric adjustments are bounded and preserve the scoring scale",()=>{
  const after=nextWeights({zoro:{count:8,misses:8},newgateReveal:{count:100,misses:100}});
  assert.ok(after.zoro>baseWeights.zoro && after.zoro<1.25*baseWeights.zoro);
  assert.ok(Math.abs(Object.values(after).reduce((a,b)=>a+b,0)-100)<1e-8);
  for(const key of contextOnly)assert.equal(after[key],0);
});
test("each game grades with the prior rubric and publishes a paired next engine",()=>{
  const index=read("data/training/roger-deck-rubric-index.json");let prior="RogerRubric-v2.0",evidence={};
  for(const r of index.rounds){
    const dir="data/training/roger-adaptive-"+String(r.round).padStart(2,"0");
    const record=read(dir+"/deck-rubric.json"),engine=read(dir+"/analysis.json");
    assert.equal(record.gradedWith,prior);assert.equal(record.next.engine,engine.nextVersion);
    for(const e of record.events.filter(e=>e.actor==="OPAI")){
      const v=evidence[e.id]??={count:0,misses:0};v.count++;v.misses+=1-e.quality;
    }
    assert.deepEqual(record.next.evidence,evidence);
    assert.deepEqual(record.next.weights,nextWeights(evidence));prior=record.next.version;
  }
});
