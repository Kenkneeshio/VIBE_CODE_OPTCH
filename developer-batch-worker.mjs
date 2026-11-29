import {workerData,parentPort} from "node:worker_threads";
import {openSync,writeSync,closeSync} from "node:fs";
import {runRound} from "./developer-batch.mjs";
const {config,log}=workerData;
let cancelled=false;
parentPort.on("message",msg=>{if(msg==="stop")cancelled=true;});
const file=openSync(log,"wx");
let buffer="";
try{
  for(let round=1;round<=config.rounds;round++){
    const result=await runRound(config,round,event=>{
      buffer+=JSON.stringify(event)+"\n";
      if(config.seats.some(s=>s.version==="gpt-6.2-astra") || buffer.length>32768){writeSync(file,buffer);buffer="";}
    },{stopped:()=>cancelled});
    if(buffer){writeSync(file,buffer);buffer="";}
    parentPort.postMessage(result);
  }
}finally{if(buffer)writeSync(file,buffer);closeSync(file);parentPort.close();}
