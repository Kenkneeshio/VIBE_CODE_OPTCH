import {availableParallelism} from "node:os";
import {createReadStream, createWriteStream, readFileSync} from "node:fs";
import {mkdtemp, mkdir, rename, rm, writeFile} from "node:fs/promises";
import {dirname, resolve, join} from "node:path";
import {finished} from "node:stream/promises";
import {once} from "node:events";
import {Worker, isMainThread, workerData, parentPort} from "node:worker_threads";
import {encodeDecision,encoderVersion, publicBattle} from "../neural-features.mjs";

async function collect({shard,workers,games,seed,directory}) {
  const {catalogDeck,createCatalogMatch} = await import("../catalog-game.mjs");
  const {readDeck} = await import("../deck-box.mjs");
  const read = p => JSON.parse(readFileSync(new URL("../"+p, import.meta.url)));
  const cards = read("data/cards.json"), prints = read("data/oppp-print-codes.json");
  const list = read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
  const deck = catalogDeck(readDeck(list.text,cards,prints,new Set(Object.keys(cards))));
  const stream = createWriteStream(join(directory,shard+".jsonl"));
  let menuRevision, completed=0, decisions=0, dimension, moves=0, explored=0;
  for (let game=shard; game<games; game+=workers) {
    const gameSeed=seed+"/"+game;
    let rng=2166136261;
    for (const c of gameSeed) rng=Math.imul(rng^c.charCodeAt(0),16777619);
    const random = n => {rng=(Math.imul(rng,1664525)+1013904223)>>>0;return Math.floor(rng*n/2**32);};
    const match=createCatalogMatch(deck,deck,gameSeed,game%2?"p2":"p1");
    menuRevision=match.snapshot().optionsVersion;
    let view=match.observe(), ply=0;
    const rows=[];
    while (!view.winner && ++ply<=2500) {
      const {legalActions}=view;
      if(!legalActions.length) throw Error("No legal action in "+gameSeed);
      if(legalActions.length>1 && random(16)===0) {
        const types=[...new Set(legalActions.map(a=>a.command.type))];
        const kind=types[random(types.length)], options=legalActions.filter(a=>a.command.type===kind);
        view=match.act(view.revision,options[random(options.length)].actionId);
        explored++;
      } else {
        const before=view;
        const battle=legalActions.length>1 ? publicBattle(match) : undefined;
        view=match.bot(true,undefined,false,false,false,false,0);
        if(legalActions.length<2)continue;
        const key=JSON.stringify(match.trace.at(-1).command);
        const chosen=legalActions.findIndex(a=>JSON.stringify(a.command)===key);
        if(chosen<0)throw Error("Teacher submitted action outside offered menu at "+gameSeed+" ply "+ply+": "+key);
        const features=encodeDecision(before,battle);
        dimension=features[0].length;
        rows.push({game,seat:before.activePlayer==="p1"?0:1,features,chosen});
      }
    }
    if(!view.winner)throw Error("Game exceeded ply limit: "+gameSeed);
    moves+=ply;decisions+=rows.length;
    for(const row of rows) {
      row.outcome=Number((row.seat===0?"p1":"p2")===view.winner);
      if(!stream.write(JSON.stringify(row)+"\n"))await once(stream,"drain");
    }
    if(++completed%16===0 || game+workers>=games)parentPort.postMessage({shard,completed,decisions});
  }
  stream.end();await finished(stream);
  return {menuRevision,dimension,decisions,moves,explored};
}

if(!isMainThread){
  const result=await collect(workerData);
  await writeFile(join(workerData.directory,workerData.shard+".json"),JSON.stringify(result));
} else {
  // Run from repo root: node scripts/neural-collect.mjs [games] [workers] [seed prefix] [output JSONL]
  const games=Number(process.argv[2]??128), workers=Number(process.argv[3]??Math.min(4,availableParallelism(),games));
  const seed=process.argv[4]??"neural/train-v1",output=resolve(process.argv[5]??".cache/neural/train.jsonl");
  if(!Number.isSafeInteger(games)||!Number.isSafeInteger(workers)||workers<1||workers>games||workers>availableParallelism())throw Error("Invalid game or worker count");
  await mkdir(dirname(output),{recursive:true});
  const directory=await mkdtemp(join(dirname(output),".rollout-"));
  const pool=[];
  try {
    const counts=Array(workers).fill(0);
    let nextReport=0.1;
    const jobs=Array.from({length:workers},(_,shard)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:{shard,workers,games,seed,directory}});
      pool.push(worker);
      worker.on("message",({completed})=>{
        counts[shard]=completed;
        const total=counts.reduce((a,b)=>a+b,0);
        if(total/games>=nextReport || total===games){console.error("Collected "+total+"/"+games+" games");nextReport=total/games+.1;}
      });
      return new Promise((done,fail)=>{worker.once("error",fail);worker.once("exit",code=>code?fail(Error("Worker exit "+code)):done());});
    });
    await Promise.all(jobs);
    const combined=join(directory,"train.jsonl"), destination=createWriteStream(combined);
    const result={encoderVersion,seed,games,workers,moves:0,decisions:0,explored:0};
    for(let i=0;i<workers;i++){
      const s=JSON.parse(readFileSync(join(directory,i+".json")));
      result.dimension=s.dimension;
      result.menuRevision=s.menuRevision;
      for(const key of ["moves","decisions","explored"])result[key]+=s[key];
      for await (const chunk of createReadStream(join(directory,i+".jsonl")))if(!destination.write(chunk))await once(destination,"drain");
    }
    destination.end();await finished(destination);
    await rename(combined,output);
    await writeFile(output+".meta.json",JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally {
    await Promise.all(pool.map(worker=>worker.terminate()));
    await rm(directory,{recursive:true,force:true});
  }
}
