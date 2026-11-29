import {matchupFold,supervisedChoice} from "./opai-training-split.mjs";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {promptFeatures} from "../opai-prompt-policy.mjs";
const load=p=>JSON.parse(readFileSync(p)),cards=load("data/cards.json"),samples=[];
const files=["astra-mirror-30.jsonl.gz","random-rematch-10/decisions.jsonl.gz","opai-astra-10-v2/decisions.jsonl.gz"];
for(const file of files){
 const rows=gunzipSync(readFileSync("data/training/"+file)).toString().trim().split("\n").map(JSON.parse);
 for(const r of rows){
  if(!supervisedChoice(r) || !promptFeatures(r.view,r.command,cards))continue;
  samples.push({fold:matchupFold(r.view.self.leader.cardNumber,r.view.opponent.leader.cardNumber),options:r.view.legalActions.map(a=>promptFeatures(r.view,a.command,cards)),index:r.index});
 }
}
function fit(data){
 const w={};
 for(let epoch=0;epoch<10;epoch++)for(const s of data){
  const scores=s.options.map(tokens=>tokens.reduce((sum,k)=>sum+(w[k]||0),0));
  const max=Math.max(...scores),exp=scores.map(v=>Math.exp(v-max)),total=exp.reduce((a,b)=>a+b);
  const delta=new Map();
  s.options.forEach((tokens,i)=>tokens.forEach(k=>delta.set(k,(delta.get(k)||0)+Number(i===s.index)-exp[i]/total)));
  for(const [k,d] of delta)w[k]=(w[k]||0)*0.9998+0.025*d/(1+epoch/4);
 }
 return w;
}
let correct=0,first=0;
for(let fold=0;fold<5;fold++){
 const w=fit(samples.filter(s=>s.fold!==fold));
 for(const s of samples.filter(s=>s.fold===fold)){
  const scores=s.options.map(tokens=>tokens.reduce((sum,k)=>sum+(w[k]||0),0));
  correct+=Number(scores.indexOf(Math.max(...scores))===s.index);first+=Number(s.index===0);
 }
}
const base=load("data/local-action-policy.json");
writeFileSync(process.argv[2],JSON.stringify({...base,promptWeights:fit(samples),version:process.argv[3]??base.version}));
console.log({positions:samples.length,first,correct});
