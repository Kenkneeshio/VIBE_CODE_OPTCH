import {availableParallelism} from "node:os";
import {isMainThread,parentPort,workerData} from "node:worker_threads";
import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice,neuralScores,evaluationMenu} from "../neural-controller.mjs";
import {encodeDecision,legacyEncoderVersion,publicBattle} from "../neural-features.mjs";
import {runShards,admission,gpuShare,inFlight} from "./neural-resource-pool.mjs";
import {scoringService,scoreMenus} from "./neural-score-service.mjs";
import {createHash} from "node:crypto";
import {schedule} from "./neural-deck-pool.mjs";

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
const book=process.env.OPAI_DECK_POOL?read(process.env.OPAI_DECK_POOL):null;
const catalogPairs=book?schedule(book,seedSet,0,pairs):null;
const selectedDecks=n=>book?catalogPairs[n].map(i=>book.decks[i]):[deck,deck];
const count=Number(process.argv[6]??(pairs>=64?Math.min(4,availableParallelism()):1));
if(!Number.isSafeInteger(count)||count<1 || count>availableParallelism())throw Error("Invalid evaluation worker count");
const jobs=Math.min(count,pairs);
const adaptive=process.argv[7]==="adaptive";
const gpu=adaptive || process.argv[7]==="cuda";
const audit=process.argv.includes("--audit-actions");
// A fixed reference can play the final deals while the GPU fits challengers.
// Reuse is scoped to an exact checkpoint, rules and evaluator, and deal configuration.
const cachePath=directory+"/reference-"+seedSet+".json";
const stamp=book&&isMainThread?createHash("sha256").update(JSON.stringify([modelSha256,pairs,seedSet,layout,audit,
  menuRevision,engine,catalogPairs,book.decks])).update(readFileSync(new URL(import.meta.url)))
  .update(readFileSync("catalog-game.mjs")).update(readFileSync("neural-features.mjs")).update(readFileSync("neural-controller.mjs")).digest("hex"):null;
if(stamp&&existsSync(cachePath)&&!process.argv.includes("--prepare-reference")){
  const cache=read(cachePath);
  if(cache.stamp===stamp&&cache.result.games.length===2*pairs&&!cache.result.unfinished){
    writeFileSync(directory+"/paired-"+seedSet+".json",JSON.stringify(cache.result,null,2));console.log("Verified precomputed reference");process.exit(0);
  }
}
const stats={batches:0,menus:0,options:0,tieChecks:0,cpuMenus:0};
const games=[];
function result(seed,seat,match,view,steps){
  const row={seed,seat,first:"p1",winner:view.winner,steps,...(book?{decks:selectedDecks(Number(seed.split("/").at(-1))).map(d=>d.id)}:{})};
  if(audit)row.actionsSha256=createHash("sha256").update(JSON.stringify(match.trace.map(t=>t.command))).digest("hex");
  return row;
}

// Advance independent games on CPU until each one needs a nontrivial policy decision.
// One request contains all their legal action vectors; only the engine commits moves.
async function gpuGames(){
  const deals=[];
  for(let n=workerData.shard;n<pairs;n+=jobs)for(const seat of ["p1","p2"])deals.push({seed:"neural/"+seedSet+"/"+n,seat});
  let wave=0;
  for(let start=0;start<deals.length;){
    admission();
    const size=adaptive?inFlight(32)*4:32;
    const group=deals.slice(start,start+size).map(({seed,seat})=>{
      const match=createCatalogMatch(...selectedDecks(Number(seed.split("/").at(-1))),seed,"p1",menuRevision,layout==="matched");
      return {seed,seat,match,view:match.observe(),steps:0};
    });
    start+=size;
    while(true){
      admission();
      const pending=[];
      for(const game of group){
        const {match,seat}=game;
        while(!game.view.winner && game.steps<1500){
          const v=game.view.activePlayer===seat?evaluationMenu(match,match.policyView(game.view)):game.view;
          if(v.activePlayer===seat && v.legalActions.length>1){
            pending.push({game,actions:v.legalActions,menu:encodeDecision(v,publicBattle(match),model.encoderVersion??legacyEncoderVersion)});
            break;
          }
          game.view=v.activePlayer===seat?match.act(v.revision,v.legalActions[0].actionId):match.bot(true,engine,false,false,false,false,0);
          game.steps++;
        }
      }
      if(!pending.length)break;
      const options=pending.reduce((n,p)=>n+p.menu.length,0);
      const useGpu=!adaptive || (wave++*37+workerData.shard*17)%100<gpuShare();
      const menus=pending.map(p=>p.menu);
      const scores=useGpu?await scoreMenus(model,menus):menus.flatMap(menu=>neuralScores(model,menu));
      if(useGpu){stats.batches++;stats.options+=options;stats.menus+=pending.length;}
      else stats.cpuMenus+=pending.length;
      let offset=0;
      for(const {game,menu,actions} of pending){
        let best=0,second=-Infinity;
        for(let i=1;i<menu.length;i++){
          if(scores[offset+i]>scores[offset+best]){second=scores[offset+best];best=i;}
          else second=Math.max(second,scores[offset+i]);
        }
        if(useGpu && scores[offset+best]-second<=(process.env.OPAI_SCORE_PRECISION==="fp32"?1e-4:1e-9)*Math.max(1,Math.abs(second))){
          const exact=neuralScores(model,menu);
          best=exact.indexOf(Math.max(...exact));stats.tieChecks++;
        }
        game.view=game.match.act(game.view.revision,actions[best].actionId);
        game.steps++;offset+=menu.length;
      }
    }
    games.push(...group.map(g=>result(g.seed,g.seat,g.match,g.view,g.steps)));
  }
}

if(isMainThread && (jobs>1 || gpu)){
  const scorer=gpu?scoringService(directory+"/model.json",modelSha256,["roger-public-v2","catalog-public-v1"].includes(model.encoderVersion)?94:31):null;
  const shards=[];
  try{
    await runShards(new URL(import.meta.url),jobs,shard=>({shard}),(shard,message,worker)=>{
      if(message.features){scorer.send(message,worker);return;}
      shards[shard]=message.games;
      for(const k of Object.keys(stats))stats[k]+=message.stats[k];
    },process.argv.slice(2),scorer?.failure);
    if(shards.filter(Array.isArray).length!==jobs)throw Error("Missing evaluation shard");
    games.push(...shards.flat());
    games.sort((a,b)=>Number(a.seed.split("/").at(-1))-Number(b.seed.split("/").at(-1)) || a.seat.localeCompare(b.seat));
  }finally{scorer?.close();}
}else if(gpu){await gpuGames();}
else for(let n=workerData?.shard??0;n<pairs;n+=jobs){
  for(const seat of ["p1","p2"]){
    const seed="neural/"+seedSet+"/"+n, match=createCatalogMatch(...selectedDecks(n),seed,"p1",menuRevision,layout==="matched");
    let view=match.observe(),steps=0;
    while(!view.winner && steps++<1500){
      if(steps%16===1)admission();
      if(view.activePlayer!==seat){
        view=match.bot(true,engine,false,false,false,false,0);
        continue;
      }
      view=match.act(view.revision,neuralChoice(match,model,evaluationMenu(match,match.policyView(view))).actionId);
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
if(stamp&&process.argv.includes("--prepare-reference")){
  writeFileSync(cachePath+".tmp",JSON.stringify({stamp,result}));renameSync(cachePath+".tmp",cachePath);
}else writeFileSync(directory+"/paired-"+seedSet+".json",JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({...result,games:undefined}));
}
