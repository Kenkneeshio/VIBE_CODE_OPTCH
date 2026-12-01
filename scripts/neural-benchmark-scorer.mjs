import {createReadStream} from "node:fs";
import {createInterface} from "node:readline";
import assert from "node:assert/strict";
import {loadNeuralPolicy,neuralScore,neuralScores} from "../neural-controller.mjs";
const [file,weights]=process.argv.slice(2);
const {model}=loadNeuralPolicy(weights),menus=[];
for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
  menus.push(JSON.parse(line).features);
  if(menus.length===256)break;
}
const reference=()=>menus.map(menu=>menu.map(a=>neuralScore(model,a)));
const optimized=()=>menus.map(menu=>neuralScores(model,menu));
assert.deepEqual(optimized(),reference());
const times=[[],[]];
for(let i=0;i<8;i++){
  for(const j of (i%2?[1,0]:[0,1])){
    const start=performance.now();
    [reference,optimized][j]();
    times[j].push(performance.now()-start);
  }
}
const median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
const [oldMS,newMS]=times.map(median);
console.log(JSON.stringify({menus:menus.length,options:menus.reduce((n,m)=>n+m.length,0),oldMS,newMS,speedup:oldMS/newMS,exactScores:true}));
