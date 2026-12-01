import {createHash} from "node:crypto";
import {availableParallelism} from "node:os";
import {createWriteStream,createReadStream,existsSync,readFileSync} from "node:fs";
import {mkdir,mkdtemp,link,rm,writeFile,unlink} from "node:fs/promises";
import {dirname,join} from "node:path";
import {finished} from "node:stream/promises";
import {once} from "node:events";
import {Worker} from "node:worker_threads";
import {encoderVersion} from "../neural-features.mjs";

export async function runCollection(entry,{games,workers,seed,output,options={},metadata={},totals,ledger=false}){
  if(!Number.isSafeInteger(games)||!Number.isSafeInteger(workers)||workers<1||workers>games||workers>availableParallelism())throw Error("Invalid game or worker count");
  await mkdir(dirname(output),{recursive:true});
  const outputs=[output,output+".meta.json",...(ledger?[output+".ledger.jsonl"]:[])];
  if(outputs.some(file=>existsSync(file)))throw Error("Refusing to replace an existing capture: "+output);
  const directory=await mkdtemp(join(dirname(output),".rollout-"));
  const pool=[];
  try {
    const counts=Array(workers).fill(0);
    let nextReport=0.1;
    const jobs=Array.from({length:workers},(_,shard)=>{
      const worker=new Worker(entry,{workerData:{shard,workers,games,seed,directory,...options}});
      pool.push(worker);
      worker.on("message",({completed})=>{
        counts[shard]=completed;
        const total=counts.reduce((a,b)=>a+b,0);
        if(total/games>=nextReport || total===games){console.error("Collected "+total+"/"+games+" games");nextReport=total/games+.1;}
      });
      return new Promise((done,fail)=>{worker.once("error",fail);worker.once("exit",code=>code?fail(Error("Worker exit "+code)):done());});
    });
    await Promise.all(jobs);

    const result={encoderVersion,seed,games,workers,...metadata};
    for(let i=0;i<workers;i++){
      const s=JSON.parse(readFileSync(join(directory,i+".json")));
      result.dimension=s.dimension;
      result.menuRevision=s.menuRevision;
      for(const key of totals)result[key]=(result[key]??0)+s[key];
    }
    const artifacts=[];
    for(const [suffix,target,key] of [[".jsonl",output,"dataSha256"],...(ledger?[[".ledger.jsonl",output+".ledger.jsonl","ledgerSha256"]]:[])]){
      const combined=join(directory,"combined"+suffix),dest=createWriteStream(combined),digest=createHash("sha256");
      try {
        for(let i=0;i<workers;i++)for await(const chunk of createReadStream(join(directory,i+suffix))){
          digest.update(chunk);
          if(!dest.write(chunk))await once(dest,"drain");
        }
        dest.end();await finished(dest);
      } finally {dest.destroy();}
      result[key]=digest.digest("hex");
      artifacts.push([combined,target]);
    }
    if(ledger){
      const {verifyCapture}=await import("./neural-verify-ledger.mjs");
      result.replayVerification=await verifyCapture(artifacts[0][0],artifacts[1][0],result);
    }
    const manifest=join(directory,"manifest.json");
    await writeFile(manifest,JSON.stringify(result,null,2));
    artifacts.push([manifest,output+".meta.json"]); // Commit marker follows every data file.
    const created=[];
    try {
      for(const [source,target] of artifacts){await link(source,target);created.push(target);}
    } catch(error){
      for(const path of created)await unlink(path);
      throw error;
    }
    console.log(JSON.stringify(result));
  } finally {
    await Promise.all(pool.map(worker=>worker.terminate()));
    await rm(directory,{recursive:true,force:true});
  }
}
