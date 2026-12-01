// One admission decision per unfinished shard. Changing a permit never changes its seed or output order.
import {readFileSync} from "node:fs";
import {Worker,workerData} from "node:worker_threads";

export function admission(){
  const gate=workerData?.gate;
  if(!gate)return;
  while(Atomics.load(gate,0)===0)Atomics.wait(gate,0,0,500);
}
export function gpuShare(){return workerData?.gate ? Atomics.load(workerData.gate,1) : 100;}
export function inFlight(normal){return workerData?.gate ? Math.min(normal,Atomics.load(workerData.gate,2)) : normal;}

export async function runShards(entry, workers, makeData, receive, argv=[], failure){
  const controlPath=process.env.OPAI_RESOURCE_CONTROL;
  const handles=new Map();
  let next=0,timer,limit=workers,gpu=100,width=8;
  const opened=[];
  let closed=false;
  try{
    await new Promise((resolve,reject)=>{
      failure?.catch(reject);
      function schedule(){
        try{
          if(controlPath){
            try{
              const control=JSON.parse(readFileSync(controlPath,"utf8"));
              limit=Math.max(1,Math.min(workers,control.workers));
              gpu=control.gpuShare;width=control.inFlight;
            }catch(error){if(!["EBUSY","EPERM","ENOENT"].includes(error.code))throw error;}
          }
          while(next<workers && handles.size<limit){
            const shard=next++,gate=new Int32Array(new SharedArrayBuffer(12));
            gate.set([1,gpu,width]);
            const data=makeData(shard);
            const worker=new Worker(entry,{workerData:{...data,...(controlPath?{gate}:{})},argv});
            opened.push(worker);
            handles.set(shard,gate);
            worker.on("error",reject);
            worker.on("message",msg=>{try{receive(shard,msg,worker);}catch(e){reject(e);}});
            worker.once("exit",code=>{
              handles.delete(shard);
              if(code!==0){reject(Error("Worker exit "+code));return;}
              if(!handles.size && next===workers)resolve();
              else if(!closed)schedule();
            });
          }
          let active=0;
          for(const gate of handles.values()){
            Atomics.store(gate,1,gpu);Atomics.store(gate,2,width);
            Atomics.store(gate,0,Number(active++<limit));Atomics.notify(gate,0);
          }
        }catch(error){reject(error);}
      }
      schedule();
      if(controlPath)timer=setInterval(schedule,250);
    });
  }finally{
    closed=true;
    clearInterval(timer);
    await Promise.all(opened.map(w=>w.terminate()));
  }
}
