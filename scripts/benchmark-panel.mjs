import {readFileSync,writeFileSync} from "node:fs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
const cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json");
const lists=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
const decks=lists.map(x=>catalogDeck(readDeck(x.text,cards,prints,new Set(Object.keys(cards)))));
const jobs=[];
for(let round=0;round<25;round++) for(let i=0;i<37;i++){
 const j=(i+1+round%18)%37;
 for(const flip of [false,true]) jobs.push({a:flip?j:i,b:flip?i:j,seed:"panel/"+round+"/"+i});
}
if(process.argv[2]==="worker"){
 const out=[];
 for(let i=+process.argv[3];i<jobs.length;i+=10){
  const {a,b,seed}=jobs[i],m=createCatalogMatch(decks[a],decks[b],seed);
  let o=m.observe();for(let n=0;n<1000&&!o.winner;n++)o=m.bot();
  if(!o.winner)throw Error("Stalled "+i+" "+JSON.stringify(m.trace.slice(-3)));
  out.push([i,o.winner==="p1"?a:b]);
 }
 console.log(JSON.stringify(out));
}else{
 const parts=await Promise.all(Array.from({length:10},(_,i)=>promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),"worker",i])));
 const wins=lists.map(()=>0);
 for(const part of parts)for(const [,w] of JSON.parse(part.stdout))wins[w]++;
 writeFileSync(process.argv[2],JSON.stringify(lists.map((x,i)=>({name:x.name,leader:x.leader,wins:wins[i],games:100})),null,2));
}
