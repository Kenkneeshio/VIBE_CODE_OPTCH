import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {parentPort} from "node:worker_threads";

// Combine pending worker menus into a single CUDA launch and return original menu order.
export function scoringService(modelFile,sha,shared){
  let service,reader,scheduled=false,closed=false,next=0,fail;
  const failure=new Promise((_,reject)=>{fail=reject;});
  const waiting=new Map(),queued=[];
  function start(){
    service=spawn(process.env.OPAI_EVAL_PYTHON??"python",["scripts/neural-gpu-scorer.py",modelFile,sha],
      {stdio:["pipe","pipe","inherit"],windowsHide:true});
    service.once("error",fail);service.stdin.on("error",fail);
    service.once("exit",code=>{if(!closed)fail(Error("CUDA scorer exited: "+code));});
    reader=createInterface({input:service.stdout});
    reader.on("line",line=>{
      try{
        const [id,scores]=JSON.parse(line),batch=waiting.get(id);
        let offset=0;
        for(const {options,worker} of batch){worker.postMessage(scores.slice(offset,offset+options));offset+=options;}
        if(offset!==scores.length)throw Error("Incomplete CUDA scores");
        waiting.delete(id);
      }catch(error){fail(error);}
    });
  }
  function flush(){
    scheduled=false;
    if(closed)return;
    try{
      if(!service)start();
      const batch=queued.splice(0),id=next++;
      const header=Buffer.alloc(12);
      header.writeUInt32LE(id);
      header.writeUInt32LE(batch.reduce((n,r)=>n+r.options,0),4);
      header.writeUInt32LE(batch.reduce((n,r)=>n+r.lengths.length,0),8);
      waiting.set(id,batch);
      service.stdin.cork();
      service.stdin.write(header);
      for(const {lengths} of batch)service.stdin.write(Buffer.from(lengths.buffer));
      for(const {features,lengths} of batch)service.stdin.write(Buffer.from(features.buffer,0,lengths.length*shared*8));
      for(const {features,lengths} of batch)service.stdin.write(Buffer.from(features.buffer,lengths.length*shared*8));
      service.stdin.uncork();
    }catch(error){fail(error);}
  }
  return {failure,send(message,worker){queued.push({...message,worker});if(!scheduled){scheduled=true;setImmediate(flush);}},
    close(){closed=true;reader?.close();service?.stdin.end();service?.kill();}};
}

export async function scoreMenus(model,menus){
  const shared=["roger-public-v2","catalog-public-v1"].includes(model.encoderVersion)?94:31;
  const options=menus.reduce((n,menu)=>n+menu.length,0);
  const lengths=Uint32Array.from(menus,menu=>menu.length);
  const features=new Float64Array(shared*menus.length+(model.mean.length-shared)*options);
  let offset=0;
  for(const menu of menus)for(let k=0;k<shared;k++)features[offset++]=menu[0][k];
  for(const menu of menus)for(const vector of menu){
    for(let k=shared;k<vector.length;k++)features[offset++]=vector[k];
  }
  const response=once(parentPort,"message");
  parentPort.postMessage({features,lengths,options},[features.buffer,lengths.buffer]);
  const [scores]=await response;
  if(scores.length!==options)throw Error("Incomplete legal menu scores");
  return scores;
}

// Several independent collecting games in one worker can yield a decision together.
export function batchedScorer(model){
  const queued=[];
  let running=false;
  async function flush(){
    try{
      while(queued.length){
        const batch=queued.splice(0);
        try{
          const scores=await scoreMenus(model,batch.map(q=>q.menu));
          let offset=0;
          for(const {menu,resolve} of batch){resolve(scores.slice(offset,offset+menu.length));offset+=menu.length;}
        }catch(error){
          for(const entry of [...batch,...queued.splice(0)])entry.reject(error);
          return;
        }
      }
    }finally{running=false;}
  }
  return menu=>new Promise((resolve,reject)=>{
    queued.push({menu,resolve,reject});
    if(!running){running=true;setImmediate(flush);}
  });
}
