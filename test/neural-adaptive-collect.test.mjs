import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

test("adaptive CPU/CUDA rollout scores replay the same decisions and complete deals",{
  skip:!process.env.OPAI_EVAL_PYTHON
},t=>{
  const folder=mkdtempSync(join(tmpdir(),"opai-adaptive-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const control=join(folder,"control.json");
  writeFileSync(control,JSON.stringify({workers:2,gpuShare:50,inFlight:2,gpuDuty:100}));
  for(const mode of ["cpu","adaptive"]){
    const output=join(folder,mode+".jsonl");
    execFileSync(process.execPath,["scripts/neural-rl-collect.mjs","data/neural/localopaimodelv0/model.json",output,
      "adaptive-parity","6","3",".8","--self-play"],{timeout:120000,
      stdio:"pipe",env:{...process.env,OPAI_RESOURCE_CONTROL:control,OPAI_COLLECT_DEVICE:mode}});
  }
  const meta=JSON.parse(readFileSync(join(folder,"adaptive.jsonl.meta.json")));
  assert.equal(meta.games,6);
  assert(meta.gpuMenus>0&&meta.cpuMenus>0);
  assert.equal(meta.gpuMenus+meta.cpuMenus,meta.decisions);
  const read=mode=>readFileSync(join(folder,mode+".jsonl"),"utf8").trim().split("\n").map(JSON.parse);
  const cpu=read("cpu"),adaptive=read("adaptive");
  assert.equal(cpu.length,adaptive.length);
  for(let i=0;i<cpu.length;i++){
    const {oldLogP:a,...left}=cpu[i],{oldLogP:b,...right}=adaptive[i];
    assert(Math.abs(a-b)<1e-9);
    assert.deepEqual(left,right);
  }
});
