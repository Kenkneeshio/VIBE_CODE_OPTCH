import {createHash} from "node:crypto";
import {readFileSync,createWriteStream} from "node:fs";
import {writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {once} from "node:events";
import {finished} from "node:stream/promises";
import {workerData,parentPort,isMainThread} from "node:worker_threads";
import {encodeDecision,encoderVersion,publicBattle} from "../neural-features.mjs";
import {loadNeuralPolicy,neuralChoice,neuralScore} from "../neural-controller.mjs";
import {runCollection} from "./neural-pool.mjs";

const digest=data=>createHash("sha256").update(data).digest("hex");
function seeded(seed){
  let state=createHash("sha256").update(seed).digest().readUInt32LE();
  return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32;};
}

export function sampledPolicy(logits,temperature,draw){
  if(!logits.length || !logits.every(Number.isFinite) || !(temperature>0) ||
    !Number.isFinite(temperature) || draw<0 || draw>=1 || !Number.isFinite(draw))
    throw Error("Invalid policy logits, temperature, or random draw");
  const highest=Math.max(...logits);
  const weights=logits.map(x=>Math.exp((x-highest)/temperature));
  const sum=weights.reduce((a,b)=>a+b,0);
  const threshold=draw*sum;
  let mass=0;
  for(let i=0;i<weights.length;i++){
    mass+=weights[i];
    if(mass>threshold)return {index:i,logProbability:(logits[i]-highest)/temperature-Math.log(sum)};
  }
  throw Error("Invalid cumulative policy mass");
}

async function collect({shard,workers,games,seed,directory,modelFile,modelSha,engineSha,temperature,pool=[]}){
  const {createCatalogMatch,catalogDeck}=await import("../catalog-game.mjs");
  const {readDeck}=await import("../deck-box.mjs");
  const read=path=>JSON.parse(readFileSync(path));
  const engineBytes=readFileSync("data/local-action-policy.json"),engine=JSON.parse(engineBytes);
  const {model,sha256}=loadNeuralPolicy(modelFile);
  if(sha256!==modelSha||digest(engineBytes)!==engineSha||model.encoderVersion!==encoderVersion)
    throw Error("Behavior model, engine, or encoder changed");
  const opponents=pool.map(entry=>{
    const frozen=loadNeuralPolicy(entry.file);
    if(frozen.sha256!==entry.sha)throw Error("Frozen opponent checkpoint changed.");
    return frozen;
  });
  const cards=read("data/cards.json"),list=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
  const deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const output=createWriteStream(join(directory,shard+".jsonl"));
  const stats={moves:0,decisions:0,studentWins:0,dimension:model.mean.length,menuRevision:4};
  let completed=0;
  try{
    for(let game=shard;game<games;game+=workers){
      const group=seed+"/"+game,student=game%2?"p2":"p1";
      // Each opponent gets both seats. Half the deals still use the frozen engine.
      const slot=Math.floor(game/2)%(2*opponents.length||1);
      const opponent=slot<opponents.length?opponents[slot]:null;
      const match=createCatalogMatch(deck,deck,group,"p1",4);
      const draw=seeded(group+"/policy");
      const rows=[],actions=[];
      let view=match.observe();
      while(!view.winner&&actions.length<2000){
        const before=view,seat=view.activePlayer;
        let index;
        if(seat===student){
          index=0;
          if(view.legalActions.length>1){
            const features=encodeDecision(view,publicBattle(match),model.encoderVersion);
            const sample=sampledPolicy(features.map(x=>neuralScore(model,x)),temperature,draw());
            index=sample.index;
            rows.push({game,group,seat,ply:actions.length,features,played:index,oldLogP:sample.logProbability});
          }
          view=match.act(view.revision,view.legalActions[index].actionId);
        }else if(opponent){
          const action=neuralChoice(match,opponent.model);
          index=before.legalActions.findIndex(a=>a.actionId===action.actionId);
          view=match.act(view.revision,action.actionId);
        }else {
          view=match.bot(true,engine,false,false,false,false,0);
          const cmd=JSON.stringify(match.trace.at(-1).command);
          index=before.legalActions.findIndex(a=>JSON.stringify(a.command)===cmd);
        }
        if(index<0 || JSON.stringify(match.trace.at(-1).command)!==JSON.stringify(before.legalActions[index].command))
          throw Error("Executed action disagrees with recorded action");
        actions.push({seat,action:before.legalActions[index].command});
      }
      if(!view.winner || !rows.length)throw Error("Incomplete game "+group);
      const outcome=Number(view.winner===student);
      stats.studentWins+=outcome;stats.moves+=actions.length;stats.decisions+=rows.length;
      rows.at(-1).replay={group,opponentSha:opponent?.sha256??engineSha,student,first:"p1",winner:view.winner,actions};
      for(const row of rows)if(!output.write(JSON.stringify({...row,outcome})+"\n"))await once(output,"drain");
      if(++completed%8===0 || game+workers>=games)parentPort.postMessage({completed});
    }
    output.end();await finished(output);
    await writeFile(join(directory,shard+".json"),JSON.stringify(stats));
  }finally{output.destroy();}
}

if(!isMainThread){await collect(workerData);}
else if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [modelFile,output,seed="neural/rl-experiment",gameArg="160",workerArg="2",tempArg=".8",...opponentFiles]=process.argv.slice(2);
  if(!modelFile||!output)throw Error("Usage: node scripts/neural-rl-collect.mjs model.json output.jsonl [seed] [games] [workers] [temperature]");
  const pool=opponentFiles.map(file=>({file:resolve(file),sha:loadNeuralPolicy(file).sha256}));
  const modelSha=loadNeuralPolicy(modelFile).sha256;
  const engine=readFileSync("data/local-action-policy.json"),engineSha=digest(engine);
  const temperature=Number(tempArg);
  if(!(temperature>0)||!Number.isFinite(temperature))throw Error("Invalid temperature");
  await runCollection(new URL(import.meta.url),{games:Number(gameArg),workers:Number(workerArg),output:resolve(output),seed,
    options:{modelFile:resolve(modelFile),modelSha,engineSha,temperature,pool},
    metadata:{frozenOpponentPool:pool.map(p=>p.sha),behavior:"stochastic_neural_softmax",visibility:"standard",temperature,modelSha,engineSha,engineVersion:JSON.parse(engine).version},
    totals:["moves","decisions","studentWins"]});
}
