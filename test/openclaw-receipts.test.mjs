import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {askOpenRouter} from "../scripts/openclaw-benchmark.mjs";

test("resuming an answered gateway position reuses its choice and records the reported price once",async t=>{
  const root=mkdtempSync(join(tmpdir(),"opai-receipt-")),dir=join(root,"series"),spool=join(root,"requests");
  const old=process.env.OPAI_OPENCLAW_WORKSPACE;
  t.after(()=>{if(old===undefined)delete process.env.OPAI_OPENCLAW_WORKSPACE;else process.env.OPAI_OPENCLAW_WORKSPACE=old;rmSync(root,{recursive:true,force:true});});
  process.env.OPAI_OPENCLAW_WORKSPACE=root;mkdirSync(dir);mkdirSync(spool);writeFileSync(join(dir,"spool.enabled"),"");
  const prompt="test position",model="deepseek/deepseek-v4.1-flash-1017",effort="low",context=[{game:3,revision:17}];
  const hash=x=>createHash("sha256").update(x).digest("hex"),id=hash(JSON.stringify([model,effort,hash(prompt),context]));
  const file=join(spool,id+".answer"),receipt={ok:true,provider:"openrouter",model,usage:{total:20,cost:{total:.001,totalOrigin:"provider-billed"}},outputs:[{text:"example choice"}]};
  writeFileSync(file,JSON.stringify(receipt));
  for(let i=0;i<2;i++)assert.equal(await askOpenRouter({prompt,model,effort,dir,context}),"example choice");
  const calls=readFileSync(join(dir,"provider-calls.jsonl"),"utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length,1);assert.equal(calls[0].id,id);assert.equal(calls[0].cost,.001);
  writeFileSync(file,JSON.stringify({...receipt,model:"another model"}));
  await assert.rejects(askOpenRouter({prompt,model,effort,dir,context}),/Unexpected gateway model/);
});
