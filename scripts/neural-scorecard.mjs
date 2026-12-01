import assert from "node:assert/strict";
import {createReadStream,readFileSync,writeFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {profileFor} from "../opai-open-hand.mjs";
import {inspectOpportunity} from "../opai-deck-rubric.mjs";
import {reviewGeneralPlay} from "../public/general-play.mjs";

export const rubric=[
 ["win","Paired engine win rate","Games won / completed engine benchmark games","release"],
 ["first","Going-first win rate","Wins going first / completed games going first","release"],
 ["second","Going-second win rate","Wins going second / completed games going second","release"],
 ["gain","Gain over starting model","Candidate wins minus baseline wins / matched seat-swapped deals","release"],
 ["regret","Branch loss rate","Played move lost / decisive paired alternative continuations","replay"],
 ["rescue","Zero-Life rescue declined","Passes / hitting Leader attacks at zero Life with a sufficient legal printed counter","replay"],
 ["overcounter","Unnecessary counter spend","Counters after defender already leads / counter uses","replay"],
 ["counterTarget","Counter target accuracy","Counters targeting the attacked card / targeted counter uses","replay"],
 ["efficient","Single-card counter economy","Minimum sufficient symbol spent / symbol counters with a sufficient single-card option","replay"],
 ["blocker","Blocker conservation","Passes / blocker offers on attacks already below defender power","replay"],
 ["attack","Attack power threshold","Attacks reaching displayed target power / graded attacks","context"],
 ["openingCurve","Roger opening curve","Keeps with ramp and payoff or redraws of five expensive cards / such graded opening hands","context"],
 ["search","Search hit taken","Successful keeps / search resolutions with an eligible hit","context"],
 ["rush","Rush pressure used","Fresh reachable attacks taken / those attacks plus turns ended while one remained","context"],
 ["finish","Modeled lethal converted","Finishing Leader attacks / graded attack-or-end decisions with a modeled forced win","replay"],
 ["readyDon","DON!! on an available attacker","Attachments to ready legal attackers / graded attachments without printed DON!! effect","context"],
 ["cost","Event prerequisites available","Condition and resource checks met / graded Scrap and Divine Departure plays","context"],
 ["reserve","Counter Event reserve","Reserve preserved / graded low-Life decisions to retain or spend final DON!! backing Scrap","context"],
 ["ramp","Optional ramp taken","Free one-DON!! gains taken / eligible offers","context"],
 ["leader","Roger ten-DON!! sequencing","Ramp before Leader swing / graded nine-DON!! swing-or-ramp decisions","replay"],
 ["newgate","Newgate before Roger attacks","Newgate played first / graded swing-or-play windows","replay"],
 ["burst","Double Attack pressure","Leader targets / graded Roger attacks with Newgate and two or more opposing Life","context"],
 ["printedSetup","Named combo setup","Payoffs with enabler on field / graded named-combo payoff plays","context"],
 ["rampSetup","Oden and Buggy ramp setup","Plays with attached DON!! / graded Oden or Buggy plays with DON!! remaining in deck","replay"],
 ["counterplay","Pressure on opposing Newgate","Power-reaching attacks / attacks targeting rested opposing Newgate","context"],
 ["coverage","Decision coverage by game stage","Multi-choice decisions in turns 1–4, 5–8 and 9+ / all sampled multi-choice decisions","sampling"],
 ["replay","Replay agreement","Sampled games reproducing every command, actor and winner / sampled games","integrity"],
 ["brier","Position-value calibration","Mean squared error of predicted win probability on held-out decisions","learning"],
 ["kl","Policy change per decision","Mean held-out KL divergence of the updated policy relative to the frozen behavior policy","learning"],
 ["aliases","Indistinguishable decisive alternatives","Decisive branch pairs with identical encoded inputs / decisive pairs","engineering"]
];
assert.equal(rubric.length,30);
assert.equal(new Set(rubric.map(r=>r[0])).size,30);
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
     const state=m.snapshot().state,battle=state.turn.battle;
     for(const item of inspectOpportunity(v,action,state,profile)){
       const key=["oden","buggy"].includes(item.id)?"rampSetup":item.id;
       if(result[key])add(key,key==="overcounter"?1-item.quality:item.quality);
     }
     for(const c of reviewGeneralPlay(v,battle,action,profile)){
       if(c.category==="Single-card counter efficiency")add("efficient",c.met);
       if(c.category==="DON!! on a ready attacker")add("readyDon",c.met);
     }
     if(battle && v.battleStep==="COUNTER_STEP" && v.self.lifeCount===0 && battle.targetInstanceId===v.self.leader.instanceId &&
        battle.attackerPower>=battle.defenderPower && v.legalActions.some(({command:c})=>c.type==="USE_COUNTER" &&
        c.counterTargetInstanceId===battle.targetInstanceId && v.self.hand.find(h=>h.instanceId===c.cardInstanceId)?.counter>battle.attackerPower-battle.defenderPower)){
       add("rescue",action.type==="PASS");if(action.type==="PASS"&&zeroLifeExamples.length<6)zeroLifeExamples.push({deal:row.group,ply});
     }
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
writeFileSync(output,JSON.stringify({sourceRound:round,behaviorModel:meta.modelSha,benchmarkModel:bench.modelSha256,benchmark:bench.seedSet,
  scoredDeals:samples,replayActions,branchTotal,examples:{branchLoss:examples,declinedRescue:zeroLifeExamples},metrics:result},null,2)+"\n");
