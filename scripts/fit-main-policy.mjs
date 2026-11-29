import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {mainPosition,mainScores} from "../local-main-policy.mjs";
const rows=gunzipSync(readFileSync("data/training/astra-mirror-30.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
for(const path of process.argv.slice(3)){
 const offset=1+Math.max(...rows.map(r=>r.game));
 const newRows=gunzipSync(readFileSync(path)).toString().trim().split("\n").map(JSON.parse);
 rows.push(...newRows.map(r=>({...r,game:offset+r.match-1})));
}
const samples=rows.filter(r=>r.view).map(r=>({game:r.game,position:mainPosition(r.view),label:r.command.type})).filter(s=>s.position?.pool.includes(s.label));
function fit(data){
 const weights={};
 for(let epoch=0;epoch<24;epoch++)for(let j=0;j<data.length;j++){
  const s=data[(j+epoch*71)%data.length],scores=mainScores(s.position,weights);
  const exp=scores.map(x=>Math.exp(x.score-scores[0].score)),sum=exp.reduce((a,b)=>a+b);
  scores.forEach(({type},i)=>{for(const key of s.position.keys){
   const k=type+"|"+key;
   weights[k]=(weights[k]||0)*0.9998+0.035/(1+epoch/5)*(Number(type===s.label)-exp[i]/sum);
  }});
 }
 return weights;
}
let matched=0;
for(let fold=0;fold<3;fold++){
 const model=fit(samples.filter(s=>s.game%3!==fold));
 for(const s of samples.filter(s=>s.game%3===fold))matched+=Number(mainScores(s.position,model)[0].type===s.label);
}
console.log(matched,"/",samples.length,"game-held-out action type matches");
const base=JSON.parse(readFileSync("data/local-action-policy.json"));
const effects={};
for(const r of rows){
 const id=r.command.choiceId,desc=r.view?.prompt?.effectDescription;
 if(!desc || !id?.startsWith("choose-value:"))continue;
 const key=JSON.stringify([desc,r.view.legalActions.map(a=>a.command.choiceId)]);
 const counts=effects[key]??={};counts[id]=(counts[id]||0)+1;
}
writeFileSync(process.argv[2],JSON.stringify({...base,tactics:true,main:fit(samples),effects}));
