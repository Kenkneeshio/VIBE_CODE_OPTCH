import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

test("offline CUDA evaluation reproduces the CPU action trace for both seats",{
  skip:!process.env.OPAI_EVAL_PYTHON
},t=>{
  const folder=mkdtempSync(join(tmpdir(),"opai-cuda-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  copyFileSync("data/neural/localopaimodelv0/model.json.gz",join(folder,"model.json.gz"));
  const evaluate=(device,workers,layout)=>{
    execFileSync(process.execPath,["scripts/neural-evaluate.mjs",folder,"3","gpu-test",layout,String(workers),device,"--audit-actions"],
      {timeout:90000});
    return JSON.parse(readFileSync(join(folder,"paired-gpu-test.json")));
  };
  for(const [workers,layout] of [[1,"matched"],[2,"independent"]]){
    const cpu=evaluate("cpu",workers,layout),gpu=evaluate("cuda",workers,layout);
    assert.equal(gpu.unfinished,0);
    assert.deepEqual(gpu.games,cpu.games);
    assert(gpu.gpuScoring.options>gpu.gpuScoring.menus);
    assert(gpu.gpuScoring.batches>0);
  }
});
