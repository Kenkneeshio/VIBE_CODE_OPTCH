import {createHash} from "node:crypto";
import {readFileSync,createWriteStream,existsSync,appendFileSync,writeFileSync} from "node:fs";
import {writeFile} from "node:fs/promises";
import {join,resolve,dirname} from "node:path";
import {broadcastFrame,publishFrames} from "./neural-broadcast.mjs";
import {emptyRanks,recordGameUse,useTypes} from "./neural-rankings.mjs";
import {pathToFileURL} from "node:url";
import {once} from "node:events";
import {finished} from "node:stream/promises";
import {workerData,parentPort,isMainThread} from "node:worker_threads";
import {encodeDecision,encoderVersion,catalogEncoder,publicBattle} from "../neural-features.mjs";
import {schedule,tournamentSchedule} from "./neural-deck-pool.mjs";
import {beforeDecision,boardEncoder} from "../game-training.mjs";
import {loadNeuralPolicy,neuralChoice,neuralScores} from "../neural-controller.mjs";
import {batchedScorer} from "./neural-score-service.mjs";
import {admission,gpuShare,inFlight} from "./neural-resource-pool.mjs";
import {runCollection} from "./neural-pool.mjs";
import {trainingOpening} from "./neural-opening.mjs";

const digest=data=>createHash("sha256").update(data).digest("hex");
export function seeded(seed){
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

async function collect({shard,workers,games,seed,directory,modelFile,modelSha,engineSha,temperature,pool=[],selfPlay=false,adaptiveScoring=false,deckPool,deckSchedule,tournaments,practiceOpenings}){
  const {createCatalogMatch,catalogDeck,hydrate}=await import("../catalog-game.mjs");
  const {readDeck}=await import("../deck-box.mjs");
  const read=path=>JSON.parse(readFileSync(path));
  const engineBytes=readFileSync("data/local-action-policy.json"),engine=JSON.parse(engineBytes);
  const {model,sha256}=loadNeuralPolicy(modelFile);
  if(sha256!==modelSha||digest(engineBytes)!==engineSha||model.encoderVersion!==(deckPool?catalogEncoder:encoderVersion))
    throw Error("Behavior model, engine, or encoder changed");
  const opponents=pool.map(entry=>{
    const frozen=loadNeuralPolicy(entry.file);
    if(frozen.sha256!==entry.sha)throw Error("Frozen opponent checkpoint changed.");
    return frozen;
  });
  const cards=read("data/cards.json"),list=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
  const deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const output=createWriteStream(join(directory,shard+".jsonl"));
  const stats={moves:0,decisions:0,studentWins:0,branches:0,contrasts:0,dimension:model.mean.length,menuRevision:4,gpuMenus:0,cpuMenus:0};
  const performanceMs=stats.performanceMs={encode:0,applyAndObserve:0,branches:0,journal:0};
  function timed(key,fn){
    const start=performance.now();
    try{return fn();}finally{performanceMs[key]+=performance.now()-start;}
  }
  let completed=0;
  const roundDirectory=dirname(directory);
  if(tournaments && shard===0)writeFileSync(join(roundDirectory,"tournament-field.json"),JSON.stringify({tournaments,deckSchedule}));
  const score=batchedScorer(model);
  if (deckSchedule) stats.rankings=emptyRanks();
  async function play(game){
      const group=seed+"/"+game,student=game%2?"p2":"p1";
      // Each opponent gets both seats. Half the deals still use the frozen engine.
      const slot=Math.floor(game/2)%(2*opponents.length||1);
      const opponent=selfPlay?{model,sha256}:slot<opponents.length?opponents[slot]:null;
      const seats=deckSchedule?deckSchedule[game].map(i=>deckPool[i]):[deck,deck];
      const opening=practiceOpenings?trainingOpening(seats,group,game):null;
      const first=opening?"coin":"p1";
      const match=createCatalogMatch(...seats,group,first,4,false,opening?.winner);
      const draw=seeded(group+"/policy");
      const rows=[],actions=[];
      const usage=deckSchedule?recordGameUse():null;
      const frames=deckSchedule && (game===0 || tournaments&&tournaments[game-1]?.pod!==tournaments[game].pod)?[]:null;
      let branches=0;
      // The two continuations see the same deal. Their hidden cards never enter the policy inputs.
      async function finishOption(action,actingSeat,useGpu){
        const fork=hydrate(structuredClone(match.snapshot()));
        fork.command(view.revision,action.command);
        let obs=fork.observe();
        for(let k=0;!obs.winner && k<1000;k++){
          const scorer=obs.activePlayer===student?model:opponent?.model;
          if(!scorer){obs=fork.bot(true,engine,false,false,false,false,0);continue;}
          const menu=fork.policyView(obs);
          let pick=0;
          if(menu.legalActions.length>1){
            if(useGpu && scorer===model){
              const vectors=encodeDecision(menu,publicBattle(fork),model.encoderVersion);
              const scores=await score(vectors);
              pick=scores.indexOf(Math.max(...scores));
              const tolerance=1e-9; // Training probabilities and branches use FP64.
              if(scores.some((s,i)=>i!==pick && scores[pick]-s<=tolerance*Math.max(1,Math.abs(s)))){
                const exact=neuralScores(model,vectors);pick=exact.indexOf(Math.max(...exact));
              }
            }else{
              const selected=neuralChoice(fork,scorer,menu);
              pick=menu.legalActions.findIndex(a=>a.actionId===selected.actionId);
            }
          }
          fork.command(menu.revision,menu.legalActions[pick].command);
          obs=fork.observe();
        }
        if(!obs.winner){
          if(deckPool)return null;
          throw Error("Unfinished counterfactual at "+group);
        }
        return Number(obs.winner===actingSeat);
      }
      let view=match.observe();
      while(!view.winner&&actions.length<2000){
        if(actions.length%16===0)admission();
        if(view.activePlayer===student || selfPlay)view=match.policyView(view);
        const before=view,seat=view.activePlayer;
        let index;
        if(seat===student || selfPlay){
          index=0;
          if(view.legalActions.length>1){
            const features=timed("encode",()=>encodeDecision(view,publicBattle(match),model.encoderVersion));
            const gpu=adaptiveScoring && ((game*17+actions.length*37)%100 < gpuShare());
            const scores=gpu?await score(features):neuralScores(model,features);
            stats[gpu?"gpuMenus":"cpuMenus"]++;
            const sample=sampledPolicy(scores,temperature,draw());
            index=sample.index;
            const row={game,group,seat,ply:actions.length,features,publicBoard:beforeDecision(view),played:index,oldLogP:sample.logProbability};
            if(!pool.length && branches<2 && !view.prompt && view.turn>=3+(game%5)+3*branches){
              const order=scores.map((_,i)=>i).sort((a,b)=>scores[b]-scores[a]);
              const command=view.legalActions[index].command;
              const other=order.find(i=>i!==index && view.legalActions[i].command.type!==command.type);
              if(other!==undefined){
                const started=performance.now();
                const wins=await Promise.all([index,other].map(i=>finishOption(view.legalActions[i],seat,
                  gpu && process.env.OPAI_GPU_BRANCHES==="1")));
                performanceMs.branches+=performance.now()-started;
                branches++;
                if(wins.every(w=>w!==null)){
                  row.branch={alternatives:[index,other],wins};stats.branches++;
                  if(wins[0]!==wins[1])stats.contrasts++;
                }else stats.unresolvedBranches=(stats.unresolvedBranches??0)+1;
              }
            }
            rows.push(row);
          }
          view=timed("applyAndObserve",()=>{
            match.command(view.revision,view.legalActions[index].command);
            return match.observe();
          });
        }else if(opponent){
          const action=neuralChoice(match,opponent.model,view);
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
        const command=before.legalActions[index].command;
        if(usage && useTypes.has(command.type)){
          const card=before.self.hand.find(c=>c.instanceId===command.cardInstanceId);
          usage.action(seat,before.turn,command.type,card?.cardNumber);
        }
        if(frames){
          frames.push(broadcastFrame(before,view,before.legalActions[index].command));
          if(view.winner || frames.length%24===0){
            if(game===0)publishFrames(roundDirectory,frames,group);
            if(tournaments)publishFrames(roundDirectory,frames,group,"pod-"+tournaments[game].pod+".json");
          }
        }
      }
      if(!view.winner || !rows.length)throw Error("Incomplete game "+group+" at turn "+view.turn+" after "+actions.length+
        " actions; recent commands: "+JSON.stringify(actions.slice(-6)));
      const outcome=Number(view.winner===student);
      if(usage)usage.finish(stats.rankings,seats.map(d=>d.leader),view.winner);
      if(tournaments){
        const result={game,winner:view.winner,plies:actions.length};
        (stats.results??=[]).push(result);
        appendFileSync(join(roundDirectory,"tournament-results-"+shard+".jsonl"),JSON.stringify(result)+"\n");
      }
      stats.studentWins+=outcome;stats.moves+=actions.length;stats.decisions+=rows.length;
      rows.at(-1).replay={group,...(deckSchedule?{decks:seats.map(d=>d.id)}:{}),opponentSha:opponent?.sha256??engineSha,student,first,...(opening?{opening}:{}),winner:view.winner,actions};
      return rows.map(row=>({...row,outcome:Number(view.winner===row.seat)}));
  }
  try{
    for(let game=shard;game<games;){
      admission();
      const batch=[];
      const width=adaptiveScoring?inFlight(tournaments?16:8):1;
      while(game<games && batch.length<width){batch.push(play(game));game+=workers;}
      // Keep the capture in deterministic shard/game/ply order even if CUDA replies interleave.
      for(const rows of await Promise.all(batch)){
        const started=performance.now();
        for(const row of rows)if(!output.write(JSON.stringify(row)+"\n"))await once(output,"drain");
        performanceMs.journal+=performance.now()-started;
        if(++completed%8===0 || game>=games)parentPort.postMessage({completed});
      }
    }
    output.end();await finished(output);
    await writeFile(join(directory,shard+".json"),JSON.stringify(stats));
  }finally{output.destroy();}
}

if(!isMainThread){await collect(workerData);}
else if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [modelFile,output,seed="neural/rl-experiment",gameArg="160",workerArg="2",tempArg=".8",...opponentFiles]=process.argv.slice(2);
  if(!modelFile||!output)throw Error("Usage: node scripts/neural-rl-collect.mjs model.json output.jsonl [seed] [games] [workers] [temperature]");
  let scoringMode=process.env.OPAI_COLLECT_DEVICE,tournament=false,count=Number(gameArg),fieldSize=4;
  if(process.env.OPAI_DECK_POOL){
    const config=join(dirname(process.env.OPAI_DECK_POOL),"scoring.json");
    if(existsSync(config)){
      const settings=JSON.parse(readFileSync(config));
      scoringMode=settings.mode;
      tournament=settings.tournament===true;
      if(tournament)count=Math.max(96,24*Math.floor(count/24));
      if(tournament){
        const root=dirname(config),read=f=>JSON.parse(readFileSync(join(root,f)));
        const status=existsSync(join(root,"status.json"))?read("status.json"):{rounds:[]};
        const control=existsSync(join(root,"control.json"))?read("control.json"):{};
        const last=status.rounds.slice(-3);
        const stable=last.length===3 && last.filter(r=>r.epoch>0).length>=2 && !control.memoryPressure;
        const groups=stable?4:8;
        const possible=[32,16,8,4].filter(n=>count%(6*n)===0 && count/(6*n)>=4);
        fieldSize=possible.includes(settings.entrants)?settings.entrants:possible.find(n=>count/(6*n)>=groups)??4;
      }
      if(settings.python)process.env.OPAI_EVAL_PYTHON=settings.python;
    }
  }
  const adaptiveScoring=scoringMode==="adaptive" && process.env.OPAI_PREFETCH_CPU!=="1";
  const selfPlay=opponentFiles.includes("--self-play");
  if(selfPlay && opponentFiles.length!==1)throw Error("Self-play requires only the behavior checkpoint");
  const pool=(selfPlay?[]:opponentFiles).map(file=>({file:resolve(file),sha:loadNeuralPolicy(file).sha256}));
  const modelSha=loadNeuralPolicy(modelFile).sha256;
  const engine=readFileSync("data/local-action-policy.json"),engineSha=digest(engine);
  const temperature=Number(tempArg);
  if(!(temperature>0)||!Number.isFinite(temperature))throw Error("Invalid temperature");
  let deckOptions={},deckMeta={};
  if(process.env.OPAI_DECK_POOL){
    const file=resolve(process.env.OPAI_DECK_POOL),bytes=readFileSync(file),book=JSON.parse(bytes);
    const args=[book,process.env.OPAI_SCHEDULE_SEED,Number(process.env.OPAI_GAME_OFFSET),count];
    const event=tournament?tournamentSchedule(...args,fieldSize):null;
    const deckSchedule=event?.tables??schedule(...args);
    deckOptions={deckPool:book.decks,deckSchedule,tournaments:event?.events,practiceOpenings:!!book.catalogCards};
    deckMeta={encoderVersion:catalogEncoder,deckPoolSha:digest(bytes),scheduleOffset:Number(process.env.OPAI_GAME_OFFSET),scheduleSeed:process.env.OPAI_SCHEDULE_SEED,deckSchedule,...(event?{tournaments:event.events,entrantsPerTournament:fieldSize}:{})};
  }
  await runCollection(new URL(import.meta.url),{games:count,workers:Number(workerArg),output:resolve(output),seed,
    options:{modelFile:resolve(modelFile),modelSha,engineSha,temperature,pool,selfPlay,adaptiveScoring,...deckOptions},
    metadata:{...deckMeta,boardEncoder,policyMenuVersion:1,learningSeats:selfPlay?"both":"student",boundedUpdate:true,valueBaseline:"deal-crossfit-v1",trainingOpponent:selfPlay?"same-neural-checkpoint":pool.length?"mixed-pool":"frozen-engine",independentDrawOrders:true,frozenOpponentPool:pool.map(p=>p.sha),behavior:"stochastic_neural_softmax",visibility:"standard",temperature,modelSha,engineSha,engineVersion:JSON.parse(engine).version},
    totals:["moves","decisions","studentWins","branches","contrasts","gpuMenus","cpuMenus"]});
}
