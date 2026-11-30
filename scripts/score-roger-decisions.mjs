import {judgeContinuation} from "../opai-strength-rubric.mjs";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const policy=JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261130v6.8.json.gz")));
const key=c=>JSON.stringify(c),hash=x=>createHash("sha256").update(x).digest("hex");
const round=Number(process.argv[2]),path="data/training/roger-adaptive-"+String(round).padStart(2,"0"),schedule=read(path+"/schedule.json"),g=schedule.games[0],deck=catalogDeck(readDeck(schedule.decks[0].text,cards,prints,new Set(Object.keys(cards))));
const rows=gunzipSync(readFileSync(path+"/actions.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
const m=createCatalogMatch(deck,deck,g.seed,"p1",3),scores=[];
for(const row of rows){
 const v=m.observe();
 if(v.legalActions.length>1){
  const snapshot=m.snapshot(),actor=row.seat==="p1"?0:1;
  const preferred=hydrate(structuredClone(snapshot));preferred.bot(true,policy,false,true,true,true,0);
  const menu=[row.command,preferred.trace.at(-1).command];
  const sorted=v.legalActions.map(a=>a.command).sort((a,b)=>hash(key(a)).localeCompare(hash(key(b))));
  const types=new Set(menu.map(c=>c.type));
  for(const c of sorted)if(!types.has(c.type)){menu.push(c);types.add(c.type);}
  menu.push(...sorted);
  const choices=[...new Map(menu.map(c=>[key(c),c])).values()].slice(0,6);
  const outcomes=[];
  for(const c of choices){
    const b=hydrate(structuredClone(snapshot));try{b.command(v.revision,c);}catch{continue;}
    // Same reply policy and fixed decision horizons for both controllers.
    const {dims,value}=judgeContinuation(b,actor,cards,policy);
    outcomes.push({command:c,value,dims});
  }
  const actual=outcomes.find(o=>key(o.command)===key(row.command));
  if(!actual)throw Error("Recorded command missing from rubric");
  const best=outcomes.reduce((a,b)=>a.value>=b.value?a:b),floor=Math.min(...outcomes.map(o=>o.value)),spread=best.value-floor;
  scores.push({actor:row.seat===g.astraSeat?"Astra":"OPAI",revision:v.revision,turn:v.turn,phase:v.turn<=2?"opening":v.turn<=4?"development":"closing",alternatives:outcomes.length,
    score:spread<1?null:Math.round(100*(actual.value-floor)/spread),regret:best.value-actual.value,details:actual.dims,best:best.command,played:row.command});
 }
 m.command(v.revision,row.command);
}
writeFileSync(path+"/rubric.json",JSON.stringify(scores));
