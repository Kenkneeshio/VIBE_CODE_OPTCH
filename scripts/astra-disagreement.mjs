import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {act,eligible,sampleWorld} from "./search-world.mjs";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {neuralScores,loadNeuralPolicy,evaluationMenu} from "../neural-controller.mjs";
import {encodeDecision,publicBattle} from "../neural-features.mjs";

const root=process.env.OPAI_CF_WORK;
assert(root,"Set OPAI_CF_WORK to the experiment directory");
const read=f=>JSON.parse(readFileSync(f)), hash=x=>createHash("sha256").update(x).digest("hex");
const cards=read("data/cards.json"), ids=new Set(Object.keys(cards)), prints=read("data/oppp-print-codes.json");
const model=loadNeuralPolicy(join(root,"baseline.json")).model;
const cohorts=["karoo-mirror-20261201-astra","karoo-mirror-20261201-deepseek","r018-threeway-20261202-astra"];
function continuation(snapshot,command,actor){
  const m=hydrate(structuredClone(snapshot));m.command(snapshot.revision,command);
  let minLife=Infinity,attacks=0,counters=0;
  for(let j=0;j<1500;j++){
    const v=evaluationMenu(m,m.policyView(m.observe()));
    if(v.winner)return {win:Number(v.winner===actor),minLife,attacks,counters};
    const p=v.activePlayer===actor?v.self:v.opponent;minLife=Math.min(minLife,p.lifeCount);
    let index=0;
    if(v.legalActions.length>1){const scores=neuralScores(model,encodeDecision(v,publicBattle(m),model.encoderVersion));index=scores.indexOf(Math.max(...scores));}
    const cmd=v.legalActions[index].command;
    if(v.activePlayer===actor && cmd.type==="DECLARE_ATTACK" && cmd.targetInstanceId===v.opponent.leader.instanceId)attacks++;
    if(v.activePlayer===actor && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(cmd.type))counters++;
    m.command(v.revision,cmd);
  }
  throw Error("Nonterminal branch");
}
function review({cohort,i}){
  const dir=join("data/training",cohort), schedule=read(join(dir,"schedule.json"));
  const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids)), group=schedule.games[i].seed;
  const m=createCatalogMatch(deck,deck,group,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  const g={m,searchCount:0}, candidates=[];
  const rows=gunzipSync(readFileSync(join(dir,"game-"+(i+1)+".jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
  for(const r of rows){
    const v=m.observe(), paid=v.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(r.command));
    assert.equal(v.revision,r.revision);assert(paid>=0);
    if(r.source===schedule.model && v.legalActions.length>1 && eligible(g,v,Infinity)){
      const features=encodeDecision(v,publicBattle(m),model.encoderVersion), scores=neuralScores(model,features);
      const local=scores.indexOf(Math.max(...scores));
      if(local!==paid)candidates.push({snapshot:structuredClone(m.snapshot()),knowledge:structuredClone(g.knowledge),indices:[local,paid],
        features:[features[local],features[paid]],key:cohort+"/"+i+"/"+v.revision,revision:v.revision,
        local:v.legalActions[local].summary,paid:v.legalActions[paid].summary,actor:v.activePlayer,
        category:[local,paid].some(j=>v.legalActions[j].command.type==="DECLARE_ATTACK")?"attack":"setup"});
    }
    act(g,v,paid);
  }
  assert.equal(m.observe().winner,read(join(dir,"results.json")).games[i].winnerSeat);
  const selected=candidates.sort((a,b)=>hash(a.key).localeCompare(hash(b.key))).slice(0,cohort.includes("deepseek")?3:7);
  return selected.map(({snapshot,knowledge,indices,...record})=>{
    const original=hydrate(snapshot),v=original.observe(), pairs=[],outcomes=[];
    for(let j=0;j<12;j++){
      const world=sampleWorld(original,v,record.key+"/world/"+j,knowledge);
      const stats=indices.map(index=>continuation(world,v.legalActions[index].command,v.activePlayer));
      pairs.push(stats.map(s=>s.win));outcomes.push(stats);
    }
    return {...record,cohort,group,held:schedule.auditSeeds.includes(group),pairs,outcomes};
  });
}
if(isMainThread){
  const jobs=cohorts.flatMap(cohort=>read("data/training/"+cohort+"/schedule.json").games.map((_,i)=>({cohort,i})));
  const results=[];
  await Promise.all(Array.from({length:6},(_,i)=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{workerData:jobs.filter((_,j)=>j%6===i)});
    w.on("error",reject);w.on("message",r=>results.push(...r));w.on("exit",code=>code?reject(Error("Worker "+code)):resolve());
  })));
  mkdirSync(root,{recursive:true});
  writeFileSync(join(root,"review.json"),JSON.stringify(results.sort((a,b)=>a.key.localeCompare(b.key))));
  console.log(results.length,"reviewed disagreements across",new Set(results.map(r=>r.group)).size,"deals");
}else for(const job of workerData)parentPort.postMessage(review(job));
