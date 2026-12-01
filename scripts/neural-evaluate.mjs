import {availableParallelism} from "node:os";
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {readFileSync, writeFileSync} from "node:fs";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";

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
const games=[];
if(isMainThread && jobs>1){
  const workers=[];
  try{
    const shards=await Promise.all(Array.from({length:jobs},(_,shard)=>new Promise((done,fail)=>{
      const w=new Worker(new URL(import.meta.url),{argv:process.argv.slice(2),workerData:{shard}});
      workers.push(w);w.once("error",fail);let result;
      w.once("message",rows=>{result=rows;});
      w.once("exit",code=>code===0 && result?done(result):fail(Error("Evaluation worker failed")));
    })));
    games.push(...shards.flat());
    games.sort((a,b)=>Number(a.seed.split("/").at(-1))-Number(b.seed.split("/").at(-1)) || a.seat.localeCompare(b.seat));
  }finally{await Promise.all(workers.map(w=>w.terminate()));}
}else for(let n=workerData?.shard??0;n<pairs;n+=jobs){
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
    games.push({seed,seat,first:"p1",winner:view.winner,steps});
  }
}
if(!isMainThread){parentPort.postMessage(games);}else{
const pairScores={sweeps:0,splits:0,losses:0,incomplete:0};
for(let i=0;i<games.length;i+=2){
  const group=games.slice(i,i+2);
  const wins=group.filter(g=>g.winner===g.seat).length;
  pairScores[group.some(g=>!g.winner)?"incomplete":wins===2?"sweeps":wins===1?"splits":"losses"]++;
}
const result={layout,menuRevision,seedSet,pairScores,modelSha256,candidate:"localopaimodelv0",baseline:"localopaienginev0",engineVersion:engine.version,pairs,
  modelWins:games.filter(g=>g.winner===g.seat).length,engineWins:games.filter(g=>g.winner && g.winner!==g.seat).length,
  unfinished:games.filter(g=>!g.winner).length,games};
writeFileSync(directory+"/paired-"+seedSet+".json",JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({...result,games:undefined}));
}
