import {spawn} from "node:child_process";
import {once} from "node:events";
import {writeFileSync} from "node:fs";
import {parentPort} from "node:worker_threads";

// Combine pending worker menus into a single CUDA launch and return original menu order.
export function scoringService(modelFile,sha,shared,precision=process.env.OPAI_SCORE_PRECISION??"fp64"){
  if(!["fp32","fp64"].includes(precision))throw Error("Unknown scoring precision");
  let service,scheduled=false,closed=false,next=0,fail;
  const failure=new Promise((_,reject)=>{fail=reject;});
  const waiting=new Map(),queued=[];
  const profile={precision,launches:0,menus:0,options:0,queueMs:0,requests:0,packMs:0,submitMs:0,roundTripMs:0,h2dMs:0,forwardMs:0,d2hMs:0,peakPending:0};
  async function readResponses(){
    let pending=Buffer.alloc(0);
    for await(const chunk of service.stdout){
      pending=pending.length?Buffer.concat([pending,chunk]):chunk;
      while(pending.length>=32){
        const id=pending.readUInt32LE(),rows=pending.readUInt32LE(4),request=waiting.get(id);
        if(!request || request.rows!==rows)throw Error("Unexpected CUDA response");
        const size=32+rows*8;
        if(pending.length<size)break;
        profile.h2dMs+=pending.readDoubleLE(8);profile.forwardMs+=pending.readDoubleLE(16);profile.d2hMs+=pending.readDoubleLE(24);
        profile.roundTripMs+=performance.now()-request.started;
        let offset=32;
        for(const {options,worker} of request.batch){
          const scores=new Float64Array(options);
          for(let i=0;i<options;i++,offset+=8)scores[i]=pending.readDoubleLE(offset);
          worker.postMessage(scores,[scores.buffer]);
        }
        waiting.delete(id);pending=pending.subarray(size);schedule();
      }
    }
    if(!closed && (waiting.size||pending.length))throw Error("Truncated CUDA response");
  }
  function start(){
    service=spawn(process.env.OPAI_EVAL_PYTHON??"python",["scripts/neural-gpu-scorer.py",modelFile,sha],
      {stdio:["pipe","pipe","inherit"],windowsHide:true,env:{...process.env,OPAI_SCORE_PRECISION:precision}});
    service.once("error",fail);service.stdin.on("error",fail);
    service.once("exit",code=>{if(!closed)fail(Error("CUDA scorer exited: "+code));});
    readResponses().catch(fail);
  }
  function schedule(){
    // Keep one following transfer ready while CUDA executes the current frame.
    // Other workers accumulate in the next batch instead of queueing tiny launches.
    if(queued.length && !scheduled && !closed && waiting.size<2){scheduled=true;setImmediate(flush);}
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
      const started=performance.now(), rows=header.readUInt32LE(4);
      profile.launches++;profile.menus+=header.readUInt32LE(8);profile.options+=rows;
      for(const item of batch){profile.queueMs+=started-item.queuedAt;profile.packMs+=item.packMs;profile.requests++;}
      waiting.set(id,{batch,started,rows});
      profile.peakPending=Math.max(profile.peakPending,waiting.size);
      service.stdin.cork();
      service.stdin.write(header);
      for(const {lengths} of batch)service.stdin.write(Buffer.from(lengths.buffer));
      for(const {features,lengths} of batch)service.stdin.write(Buffer.from(features.buffer,0,lengths.length*shared*8));
      for(const {features,lengths} of batch)service.stdin.write(Buffer.from(features.buffer,lengths.length*shared*8));
      service.stdin.uncork();profile.submitMs+=performance.now()-started;
    }catch(error){fail(error);}
  }
  return {failure,profile,send(message,worker){queued.push({...message,worker,queuedAt:performance.now()});schedule();},
    close(){closed=true;service?.stdin.end();service?.kill();if(process.env.OPAI_SCORE_PROFILE)writeFileSync(process.env.OPAI_SCORE_PROFILE,JSON.stringify(profile));}};
}

export async function scoreMenus(model,menus){
  const shared=["roger-public-v2","catalog-public-v1"].includes(model.encoderVersion)?94:31;
  const started=performance.now();
  const options=menus.reduce((n,menu)=>n+menu.length,0);
  const lengths=Uint32Array.from(menus,menu=>menu.length);
  const features=new Float64Array(shared*menus.length+(model.mean.length-shared)*options);
  let offset=0;
  for(const menu of menus)for(let k=0;k<shared;k++)features[offset++]=menu[0][k];
  for(const menu of menus)for(const vector of menu){
    for(let k=shared;k<vector.length;k++)features[offset++]=vector[k];
  }
  const response=once(parentPort,"message");
  parentPort.postMessage({features,lengths,options,packMs:performance.now()-started},[features.buffer,lengths.buffer]);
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
