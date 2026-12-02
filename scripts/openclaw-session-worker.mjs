// Runs inside the installed Windows Companion session. Authentication stays with its gateway.
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {existsSync,readdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
const require=createRequire(process.env.OPENCLAW_SHIM_ENTRY);
const {callGatewayFromCli}=await import(pathToFileURL(require.resolve("openclaw/plugin-sdk/gateway-runtime")).href);
const dir=process.cwd(), active=new Set(), model="deepseek/deepseek-v4.1-flash-1017";
const save=(name,data)=>{const path=join(dir,name),tmp=path+"."+process.pid+".tmp";writeFileSync(tmp,JSON.stringify(data));renameSync(tmp,path);};
await callGatewayFromCli("health",{json:true,timeout:"15000"},{});
if(process.argv.includes("--health")){console.log("Managed gateway ready.");process.exit(0);}
async function processJob(file){
  const id=file.slice(0,-8),job=join(dir,file),session="opai-"+id;
  active.add(id);
  try{
    const r=JSON.parse(readFileSync(job,"utf8"));
    if(r.id!==id||typeof r.prompt!=="string"||r.prompt.length>1048576||r.model!==model)throw Error("invalid request");
    const result=await callGatewayFromCli("agent",{json:true,timeout:"380000",expectFinal:true},{
      agentId:"opai-benchmark",sessionId:session,sessionKey:"agent:opai-benchmark:explicit:"+session,
      message:r.prompt,thinking:"low",modelRun:true,promptMode:"none",cleanupBundleMcpOnRunEnd:true,idempotencyKey:id
    },{expectFinal:true});
    const data=result.result,meta=data?.meta?.agentMeta;
    if(!["ok","completed"].includes(result.status)||meta?.provider!=="openrouter"||meta?.model!==model){
      const error=data?.meta?.error?.message??result.summary??"provider/model attribution mismatch";
      throw Error(String(error));
    }
    const usage=meta.usage??{}, text=(data.payloads??[]).filter(p=>!p.isReasoning).map(p=>p.text??"").join("");
    if(!text.trim())throw Error("empty structured choice");
    save(id+".answer",{ok:true,provider:meta.provider,model:meta.model,usage:{input:usage.input,output:usage.output,total:usage.total,cacheRead:usage.cacheRead,
      cost:{total:usage.cost?.total,totalOrigin:usage.cost?.totalOrigin}},outputs:[{text}]});
  }catch(e){
    const reason=e.message.match(/(?:\b[45]\d\d\b|rate limit|timeout|timed out|unauthorized|not allowed|insufficient credits|attribution mismatch|empty structured choice|missing scope)/i)?.[0]??"gateway rejected";
    save(id+".answer",{ok:false,error:{message:reason}});
  }finally{active.delete(id);}
}
let idle=Date.now(),pulse=0;
while(!existsSync(join(dir,"stop"))||active.size){
  const now=Date.now(),files=readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.request$/.test(f));
  for(const f of files){
    if(existsSync(join(dir,"stop"))||active.size>=16)break;
    const id=f.slice(0,-8);
    if(!active.has(id)&&!existsSync(join(dir,id+".answer")))void processJob(f).catch(()=>{process.exitCode=1;});
  }
  if(active.size||files.length)idle=now;
  if(now-pulse>2000){save("online.json",{pid:process.pid,updated:now});pulse=now;}
  if(now-idle>900000)break;
  await wait(200);
}
if(existsSync(join(dir,"online.json")))unlinkSync(join(dir,"online.json"));
