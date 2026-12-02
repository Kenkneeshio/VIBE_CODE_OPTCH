import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {createReadStream,readFileSync,writeFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {profileFor} from "../opai-open-hand.mjs";
import {gradeChoice,rubric} from "./neural-scorecard-metrics.mjs";
export {rubric} from "./neural-scorecard-metrics.mjs";

const read=f=>JSON.parse(readFileSync(f,"utf8"));
const [root,round,benchmark,baseline,output,sampleArg]=process.argv.slice(2);
if(!output)throw Error("Usage: node scripts/neural-scorecard.mjs TRACK ROUND BENCHMARK BASELINE OUTPUT [sampleGames]");
const folder=join(root,round),data=join(folder,"games.jsonl"),meta=read(data+".meta.json"),fit=read(join(folder,"ppo-metrics.json"));
const bench=read(benchmark),old=read(baseline);
assert.equal(bench.seedSet,old.seedSet);assert.equal(bench.layout,old.layout);assert.equal(bench.engineVersion,old.engineVersion);
assert.equal(bench.unfinished+old.unfinished,0);
assert.deepEqual(bench.games.map(g=>[g.seed,g.seat,g.first]),old.games.map(g=>[g.seed,g.seat,g.first]));
const result=Object.fromEntries(rubric.map(([id,label,definition,use])=>[id,{label,definition,use,sum:0,n:0}]));
const add=(id,value,n=1)=>{result[id].sum+=Number(value);result[id].n+=n;};
add("win",bench.modelWins,bench.games.length);
for(const g of bench.games)add(g.seat===g.first?"first":"second",g.winner===g.seat);
add("gain",bench.modelWins-old.modelWins,bench.pairs);
const epoch=fit.bestEpoch?fit.epochs.find(e=>e.epoch===fit.bestEpoch).validation:fit.initial;
if(fit.valueBaseline)add("brier",fit.valueBaseline.validationBrier*fit.validationDecisions,fit.validationDecisions);
add("kl",epoch.kl*fit.validationDecisions,fit.validationDecisions);
const cards=read("data/cards.json"),list=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
const deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const profile={...profileFor(deck,cards),catalog:cards};
const samples=Math.min(meta.games,Number(sampleArg??24)), stages={opening:0,middle:0,late:0};
assert.ok(Number.isSafeInteger(samples)&&samples>=1);
const chosen=new Set(Array.from({length:samples},(_,i)=>Math.floor(i*meta.games/samples)));
const examples=[],seen=new Set(),zeroLifeExamples=[];
let branchTotal=0,replayActions=0;
for await(const line of createInterface({input:createReadStream(data),crlfDelay:Infinity})){
 const id=Number(/^\{"game":(\d+),/.exec(line)?.[1]);assert.ok(Number.isInteger(id));
 if(!chosen.has(id))continue;
 const row=JSON.parse(line);
 if(row.branch){
   branchTotal++;
   const [a,b]=row.branch.alternatives,[x,y]=row.branch.wins;
   if(x!==y){add("regret",x<y);add("aliases",JSON.stringify(row.features[a])===JSON.stringify(row.features[b]));
     if(x<y && examples.length<6)examples.push({deal:row.group,ply:row.ply});}
 }
 if(!row.replay)continue;
 const replay=row.replay,m=createCatalogMatch(deck,deck,row.group,"p1",4,false);let v=m.observe();
 for(const [ply,{seat,action}] of replay.actions.entries()){
   assert.equal(v.activePlayer,seat);
   const option=v.legalActions.find(a=>JSON.stringify(a.command)===JSON.stringify(action));assert.ok(option);
   if((meta.learningSeats==="both"||seat===replay.student) && v.legalActions.length>1){
     const state=m.snapshot().state;
     gradeChoice(v,action,state,profile,(id,value)=>{
       add(id,value);
       if(id==="rescue"&&value&&zeroLifeExamples.length<6)zeroLifeExamples.push({deal:row.group,ply});
     });
     stages[v.turn<=4?"opening":v.turn<=8?"middle":"late"]++;
   }
   v=m.act(v.revision,option.actionId);replayActions++;
 }
 assert.equal(v.winner,replay.winner);assert.ok(!seen.has(id));seen.add(id);add("replay",1);
}
assert.equal(seen.size,samples);
for(const m of Object.values(result))m.value=m.n?m.sum/m.n:null;
result.coverage.n=Object.values(stages).reduce((a,b)=>a+b,0);
result.coverage.value=Object.fromEntries(Object.entries(stages).map(([k,n])=>[k,{count:n,share:n/result.coverage.n}]));
delete result.coverage.sum;
writeFileSync(output,JSON.stringify({sourceRound:round,behaviorModel:meta.modelSha,fitModel:createHash("sha256").update(readFileSync(join(folder,"model.json"))).digest("hex"),benchmarkModel:bench.modelSha256,benchmark:bench.seedSet,
  scoredDeals:samples,replayActions,branchTotal,examples:{branchLoss:examples,declinedRescue:zeroLifeExamples},metrics:result},null,2)+"\n");
