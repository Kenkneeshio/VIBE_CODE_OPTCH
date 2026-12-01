import {availableParallelism} from "node:os";
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {readFileSync, writeFileSync} from "node:fs";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice,neuralScores} from "../neural-controller.mjs";
import {encodeDecision,encoderVersion,legacyEncoderVersion,publicBattle} from "../neural-features.mjs";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {once} from "node:events";
import {createHash} from "node:crypto";

const read=path=>JSON.parse(readFileSync(path,"utf8"));
const directory=process.argv[2]??".cache/neural";
const seedSet=process.argv[4]??"roger-development-v0";
if(!/^[A-Za-z0-9_-]+$/.test(seedSet))throw Error("Invalid seed set");
const layout=process.argv[5]??"matched";
if(!["matched","independent"].includes(layout))throw Error("Unknown deal layout");
const pairs=Number(process.argv[3]??10);
if(!Number.isSafeInteger(pairs)||pairs<1)throw Error("Expected positive pair count");
const {model,sha256:modelSha256}=loadNeuralPolicy(directory+"/model.json");
const menuRevision=4;
const cards=read("data/cards.json"), prints=read("data/oppp-print-codes.json");
const list=read("public/preloaded-decks.json").find(d=>d.text.includes("OP13-003") && /Roger/i.test(d.name));
const deck=catalogDeck(readDeck(list.text,cards,prints,new Set(Object.keys(cards))));
const engine=read("data/local-action-policy.json");
const count=Number(process.argv[6]??(pairs>=64?Math.min(4,availableParallelism()):1));
if(!Number.isSafeInteger(count)||count<1 || count>availableParallelism())throw Error("Invalid evaluation worker count");
const jobs=Math.min(count,pairs);
const gpu=process.argv[7]==="cuda";
const audit=process.argv.includes("--audit-actions");
const stats={batches:0,menus:0,options:0,tieChecks:0};
const games=[];
function result(seed,seat,match,view,steps){
  const row={seed,seat,first:"p1",winner:view.winner,steps};
  if(audit)row.actionsSha256=createHash("sha256").update(JSON.stringify(match.trace.map(t=>t.command))).digest("hex");
  return row;
}

// Advance independent games on CPU until each one needs a nontrivial policy decision.
// One request contains all their legal action vectors; only the engine commits moves.
async function gpuGames(){
  const deals=[];
  for(let n=workerData.shard;n<pairs;n+=jobs)for(const seat of ["p1","p2"])deals.push({seed:"neural/"+seedSet+"/"+n,seat});
  for(let start=0;start<deals.length;start+=32){
    const group=deals.slice(start,start+32).map(({seed,seat})=>{
      const match=createCatalogMatch(deck,deck,seed,"p1",menuRevision,layout==="matched");
      return {seed,seat,match,view:match.observe(),steps:0};
    });
    while(true){
      const pending=[];
      for(const game of group){
        const {match,seat}=game;
        while(!game.view.winner && game.steps<1500){
          const v=game.view;
          if(v.activePlayer===seat && v.legalActions.length>1){
            pending.push({game,menu:encodeDecision(v,publicBattle(match),model.encoderVersion??legacyEncoderVersion)});
            break;
          }
          game.view=v.activePlayer===seat?match.act(v.revision,v.legalActions[0].actionId):match.bot(true,engine,false,false,false,false,0);
          game.steps++;
        }
      }
      if(!pending.length)break;
      const options=pending.reduce((n,p)=>n+p.menu.length,0);
      const shared=model.encoderVersion===encoderVersion?94:31;
      const lengths=Uint32Array.from(pending,p=>p.menu.length);
      const features=new Float64Array(shared*pending.length+(model.mean.length-shared)*options);
      let offset=0;
      for(const {menu} of pending)for(let k=0;k<shared;k++)features[offset++]=menu[0][k];
      for(const {menu} of pending)for(const vector of menu){
        for(let k=shared;k<vector.length;k++)features[offset++]=vector[k];
      }
      const response=once(parentPort,"message");
      parentPort.postMessage({features,lengths,options},[features.buffer,lengths.buffer]);
      const [scores]=await response;
      if(scores.length!==options)throw Error("Incomplete legal menu scores");
      offset=0;stats.batches++;stats.options+=options;stats.menus+=pending.length;
      for(const {game,menu} of pending){
        let best=0,second=-Infinity;
        for(let i=1;i<menu.length;i++){
          if(scores[offset+i]>scores[offset+best]){second=scores[offset+best];best=i;}
          else second=Math.max(second,scores[offset+i]);
        }
        if(scores[offset+best]-second<=1e-9*Math.max(1,Math.abs(second))){
          const exact=neuralScores(model,menu);
          best=exact.indexOf(Math.max(...exact));stats.tieChecks++;
        }
        game.view=game.match.act(game.view.revision,game.view.legalActions[best].actionId);
        game.steps++;offset+=menu.length;
      }
    }
    games.push(...group.map(g=>result(g.seed,g.seat,g.match,g.view,g.steps)));
  }
}

if(isMainThread && (jobs>1 || gpu)){
  const workers=[];
  let service,reader,serviceError,stopping=false;
  const failed=new Promise((_,reject)=>{serviceError=reject;});
  try{
    if(gpu){
      service=spawn(process.env.OPAI_EVAL_PYTHON??"python",["scripts/neural-gpu-scorer.py",directory+"/model.json",modelSha256],
        {stdio:["pipe","pipe","inherit"],windowsHide:true});
      service.once("error",serviceError);
      service.stdin.on("error",serviceError);
      service.once("exit",code=>{if(!stopping)serviceError(Error("CUDA scorer exited: "+code));});
      reader=createInterface({input:service.stdout});
      reader.on("line",line=>{
        try{
          const [shard,scores]=JSON.parse(line);
          workers[shard].postMessage(scores);
        }catch(error){serviceError(error);}
      });
    }
    const pending=Promise.all(Array.from({length:jobs},(_,shard)=>new Promise((done,fail)=>{
      const w=new Worker(new URL(import.meta.url),{argv:process.argv.slice(2),workerData:{shard}});
      workers.push(w);w.once("error",fail);let result;
      w.on("message",message=>{
        if(message.features){
          const header=Buffer.alloc(12);
          header.writeUInt32LE(shard);header.writeUInt32LE(message.options,4);header.writeUInt32LE(message.lengths.length,8);
          service.stdin.write(header);service.stdin.write(Buffer.from(message.lengths.buffer));service.stdin.write(Buffer.from(message.features.buffer));
        }else{
          result=message.games;
          for(const k of Object.keys(stats))stats[k]+=message.stats[k];
        }
      });
      w.once("exit",code=>code===0 && result?done(result):fail(Error("Evaluation worker failed")));
    })));
    const shards=await Promise.race([pending,failed]);
    games.push(...shards.flat());
    games.sort((a,b)=>Number(a.seed.split("/").at(-1))-Number(b.seed.split("/").at(-1)) || a.seat.localeCompare(b.seat));
  }finally{
    stopping=true;reader?.close();service?.stdin.end();service?.kill();
    await Promise.all(workers.map(w=>w.terminate()));
  }
}else if(gpu){await gpuGames();}
else for(let n=workerData?.shard??0;n<pairs;n+=jobs){
  for(const seat of ["p1","p2"]){
    const seed="neural/"+seedSet+"/"+n, match=createCatalogMatch(deck,deck,seed,"p1",menuRevision,layout==="matched");
    let view=match.observe(),steps=0;
    while(!view.winner && steps++<1500){
      if(view.activePlayer!==seat){
        view=match.bot(true,engine,false,false,false,false,0);
        continue;
      }
      view=match.act(view.revision,neuralChoice(match,model,view).actionId);
    }
    games.push(result(seed,seat,match,view,steps));
  }
}
if(!isMainThread){parentPort.postMessage({games,stats});}else{
const pairScores={sweeps:0,splits:0,losses:0,incomplete:0};
for(let i=0;i<games.length;i+=2){
  const group=games.slice(i,i+2);
  const wins=group.filter(g=>g.winner===g.seat).length;
  pairScores[group.some(g=>!g.winner)?"incomplete":wins===2?"sweeps":wins===1?"splits":"losses"]++;
}
const result={layout,menuRevision,seedSet,pairScores,modelSha256,candidate:"localopaimodelv0",baseline:"localopaienginev0",engineVersion:engine.version,pairs,
  modelWins:games.filter(g=>g.winner===g.seat).length,engineWins:games.filter(g=>g.winner && g.winner!==g.seat).length,
  unfinished:games.filter(g=>!g.winner).length,...(gpu?{gpuScoring:stats}:{}),games};
writeFileSync(directory+"/paired-"+seedSet+".json",JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({...result,games:undefined}));
}
