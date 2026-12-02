import { execFile } from "node:child_process";
import { randomUUID,createHash } from "node:crypto";
import { appendFileSync,writeFileSync,unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const run=promisify(execFile);
const pinned="deepseek/deepseek-v4.1-flash-1017";
const quote=value=>"'"+value.replaceAll("'","''")+"'";

export async function askOpenRouter({prompt,model,effort,dir,context}){
  if(model!==pinned||effort!=="low")throw Error("Unsupported benchmark configuration");
  const shared=process.env.OPAI_OPENCLAW_WORKSPACE??join(process.env.PUBLIC,"Documents","OPAI-Benchmark");
  const host=process.env.OPAI_CLAWCTL??join(process.env.LOCALAPPDATA,"Microsoft","WindowsApps","OpenClawFoundation.OpenClawGateway_rfcbke2p71se2","clawctl.exe");
  const file="position-"+randomUUID()+".txt",path=join(shared,file);
  const hash=createHash("sha256").update(prompt).digest("hex");
  writeFileSync(path,prompt,{encoding:"utf8",flag:"wx"});
  // Only the generated filename enters the shell command. The CLI reads game data as UTF-8.
  const command="Set-Location -LiteralPath "+quote(shared)+"; openclaw infer model run --agent opai-benchmark --gateway --model openrouter/"+pinned+" --thinking low --json --prompt-file "+file+"; exit $LASTEXITCODE";
  try{
    for(let attempt=1;;attempt++){
      let raw;
      try{
        ({stdout:raw}=await run(host,["pwsh","--command",command],{windowsHide:true,timeout:240000,maxBuffer:2**20,encoding:"utf8"}));
      }catch(e){
        if(!e.stdout?.trim()){
          const hint=String(e.stderr??"").match(/rate limit|too many|session host|not ready|timed out|timeout|failed to connect|access denied|sharing violation|unavailable/i)?.[0]??"launcher";
          appendFileSync(join(dir,"provider-calls.jsonl"),JSON.stringify({time:new Date().toISOString(),context,hash,attempt,status:e.killed?"timeout":hint})+"\n");
          if(!e.killed && attempt<4 && Number(e.code)===1 && hint!=="access denied"){
            await delay(2000*attempt+Math.floor(Math.random()*1500));continue;
          }
          throw Error("OpenClaw inference transport failed ("+(e.killed?"timeout":hint)+")");
        }
        raw=e.stdout;
      }
      const response=JSON.parse(raw.replace(/^\uFEFF/,"").trim());
      if(!response.ok){
        const message=String(response.error?.message??"Unspecified gateway error");
        const transient=/429|rate.limit|gateway timeout|temporarily unavailable|\b50[234]\b/i.test(message);
        const status=message.match(/\b[45]\d\d\b/)?.[0]??(/timeout|timed out/i.test(message)?"timeout":/rate.limit/i.test(message)?"rate-limit":/temporarily unavailable/i.test(message)?"unavailable":"unclassified");
        appendFileSync(join(dir,"provider-calls.jsonl"),JSON.stringify({time:new Date().toISOString(),context,hash,attempt,status})+"\n");
        if(!transient||attempt>=3)throw Error("OpenClaw/OpenRouter declined the inference ("+status+"). Moves are journaled.");
        await delay(5000*attempt);
        continue;
      }
      if(response.provider!=="openrouter"||response.model!==pinned)throw Error("OpenClaw returned an unexpected provider or model");
      const usage=response.usage??{};
      appendFileSync(join(dir,"provider-calls.jsonl"),JSON.stringify({time:new Date().toISOString(),context,hash,
        provider:response.provider,model:response.model,effort,input:usage.input,output:usage.output,cacheRead:usage.cacheRead,
        total:usage.total,cost:usage.cost?.total,costSource:usage.cost?.totalOrigin})+"\n");
      const text=response.outputs?.map(o=>o.text??"").join("").trim();
      if(!text)throw Error("Invalid model answer: empty response");
      return text;
    }
  }finally{unlinkSync(path);}
}
