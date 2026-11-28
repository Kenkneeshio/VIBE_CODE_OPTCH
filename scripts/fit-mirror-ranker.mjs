import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {decisionFeatures} from "../local-action-ranker.mjs";
const dir=".cache/astra-mirror-30";
const samples=[];
const games=process.argv[2]?.split(",").map(Number) ?? Array.from({length:30},(_,i)=>i);
for(const i of games){
 const path=join(dir,i+".jsonl");
 if(!existsSync(path))continue;
 for(const line of readFileSync(path,"utf8").trim().split("\n").filter(Boolean)){
   const r=JSON.parse(line);if(!r.view || r.source!=="gpt-6.2-astra" || r.view.prompt)continue;
   const options=r.view.legalActions.filter(a=>a.command.type===r.command.type);
   if(options.length<2)continue;
   const actionId=r.view.legalActions[r.index].actionId;
   samples.push({x:options.map(a=>decisionFeatures(r.view,a)),y:options.findIndex(a=>a.actionId===actionId),game:i});
 }
}
const model=Object.create(null);
for(let epoch=0;epoch<8;epoch++){
 const rate=0.025/(1+epoch/3);
 for(let pos=0;pos<samples.length;pos++){
  const {x,y}=samples[(pos+epoch*73)%samples.length];
  const scores=x.map(tokens=>tokens.reduce((s,k)=>s+(model[k]||0),0)),max=Math.max(...scores);
  const exp=scores.map(s=>Math.exp(s-max)),sum=exp.reduce((a,b)=>a+b,0);
  const delta=new Map();
  x.forEach((tokens,j)=>{for(const k of tokens)delta.set(k,(delta.get(k)||0)+Number(j===y)-exp[j]/sum);});
  for(const [k,d] of delta)model[k]=(model[k]||0)*0.99995+rate*d;
 }
}
writeFileSync(join(dir,"ranker.json"),JSON.stringify(model));
console.log(samples.length,"non-prompt Astra decisions used to fit",Object.keys(model).length,"feature weights");
