import assert from "node:assert/strict";
import {readFileSync,readdirSync,writeFileSync} from "node:fs";
import {basename,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {createCatalogMatch} from "../catalog-game.mjs";
import {neuralScores,loadNeuralPolicy} from "../neural-controller.mjs";
import {publicBattle,encodeDecision} from "../neural-features.mjs";
import {seeded,sampledPolicy} from "./neural-rl-collect.mjs";
import {trainingOpening} from "./neural-opening.mjs";

const [round,modelFile,temperatureArg,output]=process.argv.slice(2);
const temperature=Number(temperatureArg);
assert(round && modelFile && output && temperature>0,"Supply round folder, checkpoint, temperature and report file");
const root=dirname(round), read=p=>JSON.parse(readFileSync(p)), book=read(join(root,"decks.json"));
const grid=read(join(round,"tournament-field.json")), {model,sha256}=loadNeuralPolicy(modelFile);
const recorded=new Map();
for(const file of readdirSync(round).filter(n=>/^tournament-results-\d+\.jsonl$/.test(n))){
  for(const line of readFileSync(join(round,file),"utf8").trim().split("\n").filter(Boolean)){
    const r=JSON.parse(line);assert(!recorded.has(r.game));recorded.set(r.game,r);
  }
}
const roundNumber=Number(basename(round).slice(1)), games=[];
for(const [game,table] of grid.deckSchedule.entries()){
  const seed=basename(root)+"/"+roundNumber+"/"+game, decks=table.map(i=>book.decks[i]);
  const opening=trainingOpening(decks,seed,game),m=createCatalogMatch(...decks,seed,"coin",4,false,opening.winner);
  const draw=seeded(seed+"/policy"),hash=createHash("sha256");
  let v=m.policyView(m.observe());
  for(let ply=0;ply<2000&&!v.winner;ply++){
    const index=v.legalActions.length===1?0:sampledPolicy(neuralScores(model,encodeDecision(v,publicBattle(m),model.encoderVersion)),temperature,draw()).index;
    const cmd=v.legalActions[index].command;
    hash.update(JSON.stringify(cmd)+"\n");
    m.command(v.revision,cmd);v=m.policyView(m.observe());
  }
  assert(v.winner,seed+" did not finish");
  const earlier=recorded.get(game);
  if(earlier){assert.equal(v.winner,earlier.winner,seed);assert.equal(v.revision,earlier.plies,seed);}
  games.push({game,winner:v.winner,plies:v.revision,actionsSha256:hash.digest("hex")});
}
writeFileSync(output,JSON.stringify({round:roundNumber,sha256,temperature,recorded:recorded.size,games}));
console.log("Verified",games.length,"terminal games and",recorded.size,"previously recorded results");
