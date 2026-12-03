import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync,existsSync,copyFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {Worker,isMainThread,workerData} from "node:worker_threads";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {neuralChoice,neuralScores,loadNeuralPolicy,evaluationMenu} from "../neural-controller.mjs";
import {encodeDecision,publicBattle} from "../neural-features.mjs";

const out=process.env.OPAI_CF_WORK??"runtime/training/karoo-counterfactual-20261202", training=process.env.OPAI_CF_TRAINING??"runtime/training/karoo-independent-8h-20261202";
const archive="data/training/karoo-mirror-20261201-deepseek";
mkdirSync(out,{recursive:true});
const read=p=>JSON.parse(readFileSync(p)), save=(p,x)=>writeFileSync(join(out,p),JSON.stringify(x));
const hash=x=>createHash("sha256").update(String(x)).digest("hex");
const cards=read("data/cards.json"), prints=read("data/oppp-print-codes.json"), ids=new Set(Object.keys(cards));
const decks=Object.fromEntries(read("public/preloaded-decks.json").map(d=>[d.leader,catalogDeck(readDeck(d.text,cards,prints,ids))]));
const schedule=read(join(archive,"schedule.json"));
const karoo=catalogDeck(readDeck(schedule.decks[0].text,cards,prints,ids));
const other=s=>s==="p1"?"p2":"p1";
if(isMainThread&&!existsSync(join(out,"baseline.json"))){
  const capsule="data/training/karoo-counterfactual-20261202";
  if(existsSync(join(capsule,"baseline.json.gz"))){
    writeFileSync(join(out,"baseline.json"),gunzipSync(readFileSync(join(capsule,"baseline.json.gz"))));
    save("baseline-info.json",read(join(capsule,"baseline-info.json")));
  }else{
  const state=read(join(training,"status.json"));
  copyFileSync(join(training,state.best,"model.json"),join(out,"baseline.json"));
  save("baseline-info.json",{round:state.best,devWins:state.bestDevWins});
  }
}
const baseline=loadNeuralPolicy(join(out,"baseline.json"));
const category=(v,actions)=>{
  if(v.turn<=2)return "opening";
  if(v.turnPlayer!==v.activePlayer)return "defense";
  if(actions.some(a=>a.type==="DECLARE_ATTACK"))return "attack";
  return "setup";
};
function collect(){
  const candidates=[];
  for(const [i,game] of schedule.games.entries()){
    const match=createCatalogMatch(karoo,karoo,game.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
    const moves=gunzipSync(readFileSync(join(archive,"game-"+(i+1)+".jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
    const history=[];
    for(const row of moves){
      const v=match.observe();assert.equal(v.revision,row.revision);assert.equal(v.activePlayer,row.seat);
      const actual=v.legalActions[row.index];assert.deepEqual(JSON.parse(JSON.stringify(actual.command)),row.command);
      if(row.source===schedule.model){
        const ai=neuralChoice(match,baseline.model,v);
        const local=v.legalActions.findIndex(a=>a.actionId===ai.actionId);
        const recorded=row.shadow?.index??v.legalActions.findIndex(a=>a.actionId===neuralChoice(match,loadHistorical(),v).actionId);
        if(local!==row.index && recorded!==row.index){
          const key=(i+1)+"-"+v.revision;
          candidates.push({key,game:i+1,revision:v.revision,group:game.seed,held:schedule.auditSeeds.includes(game.seed),
            category:category(v,[actual.command,v.legalActions[local].command]),actor:row.seat,
            paid:actual.summary,local:v.legalActions[local].summary,leadIn:history.slice(-2),localIndex:local,paidIndex:row.index});
        }
      }
      history.push({seat:row.seat,action:actual.summary});match.command(v.revision,row.command);
    }
    assert(match.observe().winner);
  }
  const selected=[];
  for(const [held,total] of [[true,20],[false,80]]){
    const pool=candidates.filter(c=>c.held===held).sort((a,b)=>hash(a.key).localeCompare(hash(b.key)));
    const buckets=["opening","defense","attack","setup"].map(k=>pool.filter(c=>c.category===k));
    assert(pool.length>=total);
    for(let j=0;j<total;){for(const bucket of buckets){if(bucket.length&&j<total){selected.push(bucket.pop());j++;}}}
  }
  save("positions.json",selected);
  for(const [i,g] of schedule.games.entries()){
    const wanted=new Map(selected.filter(x=>x.game===i+1).map(x=>[x.revision,x]));
    if(!wanted.size)continue;
    const m=createCatalogMatch(karoo,karoo,g.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
    for(const line of gunzipSync(readFileSync(join(archive,"game-"+(i+1)+".jsonl.gz"))).toString().trim().split("\n")){
      const r=JSON.parse(line),c=wanted.get(r.revision);
      if(c)save("position-"+c.key+".json",m.snapshot());
      m.command(r.revision,r.command);
    }
  }
  return selected;
}
let historical;
function loadHistorical(){return historical??=loadNeuralPolicy(schedule.neuralCheckpoint).model;}
// Couple the two continuations by seat and that seat's decision count.
// Randomized tie-breaking/exploration varies play while preserving the actual hidden deal.
function finish(m,models,seed){
  const visits={p1:0,p2:0};
  for(let n=0;n<2000;n++){
    const v=evaluationMenu(m,m.policyView(m.observe()));if(v.winner)return v.winner;
    let a=v.legalActions[0];
    if(v.legalActions.length>1){
      const model=models[v.activePlayer];
      const scores=neuralScores(model,encodeDecision(v,publicBattle(m),model.encoderVersion));
      const top=scores.map((_,i)=>i).sort((i,j)=>scores[j]-scores[i]);
      const random=seed?parseInt(hash(seed+"/"+v.activePlayer+"/"+visits[v.activePlayer]++).slice(0,8),16):0;
      const rank=seed&&random%100<15?Math.floor(random/100)%Math.min(3,top.length):0;
      a=v.legalActions[top[rank]];
    }
    m.act(v.revision,a.actionId);
  }
  throw Error("Game failed to reach a legal finish");
}
function branch(c){
  const snapshot=read(join(out,"position-"+c.key+".json")),base=hydrate(structuredClone(snapshot)),v=base.observe();
  const features=encodeDecision(v,publicBattle(base),baseline.model.encoderVersion);
  const pairs=[];
  for(let repeat=0;repeat<12;repeat++){
    const seed=c.key+"/"+repeat;
    pairs.push([c.localIndex,c.paidIndex].map(index=>{
      const m=hydrate(structuredClone(snapshot));m.act(v.revision,v.legalActions[index].actionId);
      return Number(finish(m,{p1:baseline.model,p2:baseline.model},seed)===c.actor);
    }));
  }
  return {...c,pairs,features:[features[c.localIndex],features[c.paidIndex]]};
}
let challenger;
function arena(task){
  challenger??=loadNeuralPolicy(join(out,"challenger.json")).model;
  const {leader,i}=task,mirror=leader===karoo.leader,seed=(process.env.OPAI_CF_EXAM_SEED??"karoo-cf-v1")+"/fresh/"+leader+"/"+i;
  const results=[];
  for(const seat of ["p1","p2"]){
    for(const version of mirror?["challenger"]:["baseline","challenger"]){
      const a=seat==="p1"?karoo:decks[leader],b=seat==="p2"?karoo:decks[leader];
      const m=createCatalogMatch(a,b,seed,"p1",4,false), model=version==="baseline"?baseline.model:challenger;
      const winner=finish(m,{[seat]:model,[other(seat)]:baseline.model},null);
      results.push({seat,version,win:winner===seat,turn:m.observe().turn,actions:m.observe().revision});
    }
  }
  return {leader,seed,results};
}
if(!isMainThread){
  const fn=workerData.mode==="review"?branch:arena;
  const {parentPort}=await import("node:worker_threads");
  for(const item of workerData.items)parentPort.postMessage(fn(item));
}else if(process.argv[2]==="verify"){
  const reviewed=read(join(out,"review.json"));
  const tested=read(join(out,"arena.json"));
  assert.equal(reviewed.length,100);
  assert.equal(new Set(reviewed.map(r=>r.key)).size,100);
  for(const category of ["opening","attack","defense","setup"]){
    const cases=reviewed.filter(r=>r.category===category);
    assert.equal(cases.length,25);
    const recalculated=branch(cases[0]);
    assert.deepEqual(recalculated.pairs,cases[0].pairs);
    assert.deepEqual(recalculated.features,cases[0].features);
  }
  for(const leader of ["OP18-001","OP06-022","OP11-041","OP18-021"]){
    const deals=tested.filter(r=>r.leader===leader);
    assert.equal(deals.length,leader==="OP18-001"?100:12);
    assert.deepEqual(arena({leader,i:0}),deals.find(r=>r.seed.endsWith("/0")));
  }
  console.log("Verified 96 branch continuations and four complete paired exam deals.");
}else{
  const mode=process.argv[2];assert(["review","arena"].includes(mode));
  const items=mode==="review"?collect():["OP18-001","OP06-022","OP11-041","OP18-021"].flatMap(leader=>Array.from({length:leader==="OP18-001"?100:12},(_,i)=>({leader,i})));
  const results=[];
  await Promise.all(Array.from({length:8},(_,i)=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL(import.meta.url),{workerData:{mode,items:items.filter((_,j)=>j%8===i)}});
    w.on("message",x=>results.push(x));w.on("error",reject);w.on("exit",n=>n?reject(Error("Worker failed "+n)):resolve());
  })));
  assert.equal(results.length,items.length);results.sort((a,b)=>(a.key??a.seed).localeCompare(b.key??b.seed));
  save(mode+".json",results);console.log(mode,results.length);
}
