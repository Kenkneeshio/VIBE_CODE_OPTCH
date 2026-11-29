import {Worker} from "node:worker_threads";
import {randomUUID,createHash} from "node:crypto";
import {mkdirSync,writeFileSync,readFileSync,renameSync,existsSync} from "node:fs";
import {join} from "node:path";
import {batchConfig,engineVersions} from "./developer-batch.mjs";
export {engineVersions};
export function developerRuns(root){
  let active;
  const directory=(owner,id)=>join(root,"developer-runs",createHash("sha256").update(owner).digest("hex"),id);
  const persist=(dir,run)=>{
    const temp=join(dir,"summary.tmp");
    writeFileSync(temp,JSON.stringify(run));renameSync(temp,join(dir,"summary.json"));
  };
  function start(owner,input){
    if(active)throw Object.assign(Error("A simulation batch is running. Try again after it finishes."),{status:409});
    const config=batchConfig(input),id=randomUUID(),dir=directory(owner,id);
    mkdirSync(dir,{recursive:true});
    const run={id,status:"running",started:new Date().toISOString(),config,results:[],wins:config.format==="1v1"?{p1:0,p2:0}:{"Team A":0,"Team B":0,Draw:0},moves:0};
    persist(dir,run);
    const worker=new Worker(new URL("./developer-batch-worker.mjs",import.meta.url),{workerData:{config,log:join(dir,"actions.ndjson")}});
    active={id,owner,worker};
    worker.on("message",r=>{
      run.results.push(r);run.moves+=r.moves;run.wins[r.winner]=(run.wins[r.winner]??0)+1;persist(dir,run);
    });
    worker.on("error",e=>{run.error=e.message;});
    worker.on("exit",code=>{
      run.status=active?.stopping?"stopped":code===0 && run.results.length===config.rounds?"complete":"failed";
      run.finished=new Date().toISOString();if(run.status==="failed")run.error??="Worker exited before all rounds finished.";
      persist(dir,run);active=undefined;
    });
    return run;
  }
  function get(owner,id){
    if(!/^[0-9a-f-]{36}$/.test(id))return;
    const dir=directory(owner,id),summary=join(dir,"summary.json");
    if(!existsSync(summary))return;
    const run=JSON.parse(readFileSync(summary));
    if(run.status==="running" && active?.id!==id)run.status="interrupted";
    return {run,log:join(dir,"actions.ndjson")};
  }
  function stop(owner,id){
    if(active?.id!==id || active.owner!==owner)return false;
    active.stopping=true;active.worker.postMessage("stop");return true;
  }
  return {start,get,stop};
}
