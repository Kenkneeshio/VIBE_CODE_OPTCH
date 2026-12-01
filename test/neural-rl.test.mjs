import test from "node:test";
import assert from "node:assert/strict";
import {sampledPolicy} from "../scripts/neural-rl-collect.mjs";

test("stochastic action index and logged probability use the identical legal distribution",()=>{
  const logits=[-1000,-1000+Math.log(3)*.8];
  const counts=[0,0];
  for(let k=0;k<200;k++){
    const {index,logProbability}=sampledPolicy(logits,.8,(k+.5)/200);
    counts[index]++;
    assert.ok(Math.abs(Math.exp(logProbability)-[.25,.75][index])<1e-10);
  }
  assert.deepEqual(counts,[50,150]);
  assert.throws(()=>sampledPolicy(logits,0,.5));
  assert.throws(()=>sampledPolicy(logits,.8,1));
  assert.deepEqual(sampledPolicy([5],1,.3),{index:0,logProbability:0});
});
