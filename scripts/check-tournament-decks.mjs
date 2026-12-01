import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {availableParallelism} from "node:os";
import {catalogDeck,createCatalogMatch,leaderColors} from "../catalog-game.mjs";
import {createStoreMatch} from "../team-match.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
const builds=load("public/tournament-decks.json"),cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json");
const keys=new Set(Object.keys(cards)),bad=[],valid=[];
for(const b of builds){
  try { valid.push({id:b.id,deck:catalogDeck(readDeck(b.text,cards,prints,keys))}); }
  catch(e){bad.push({id:b.id,error:e.message});}
}
const jobs=[];
for(let i=0;i<valid.length;i+=2)jobs.push({format:"1v1",seats:[i,(i+1)%valid.length]});
const remaining=valid.map((_,i)=>i);
function partner(a,excluded){
  const allowed=i=>!excluded.includes(i) && leaderColors(valid[a].deck.leader)!==leaderColors(valid[i].deck.leader);
  const idx=remaining.findIndex(allowed);
  return idx>=0?remaining.splice(idx,1)[0]:valid.findIndex((_,i)=>allowed(i));
}
while(remaining.length){
  const a=remaining.shift(),c=partner(a,[a]),b=remaining.shift()??valid.findIndex((_,i)=>i!==a&&i!==c);
  const d=partner(b,[a,b,c]);
  jobs.push({format:"2v2",seats:[a,b,c,d]});
}
const workers=Math.min(8,availableParallelism()),dir=".cache/tournament-audit-"+(process.argv[3]||process.pid);
mkdirSync(dir,{recursive:true});
if(process.argv[2]!==undefined){
  const out=[];
  for(let i=Number(process.argv[2]);i<jobs.length;i+=workers){
    const {format,seats}=jobs[i],ds=seats.map(i=>valid[i].deck),seed="tournament-check/"+i;
    try{
      const m=format==="1v1"?createCatalogMatch(...ds,seed,"coin"):createStoreMatch(...ds,seed,1+i%2,true);
      let v=m.observe();
      for(let k=0;!v.winner && k<(format==="1v1"?1200:2400);k++)v=m.bot();
      if(!v.winner || (v.score && v.score.A+v.score.B!==5))throw Error("No valid outcome: "+JSON.stringify(m.trace.slice(-2)));
      out.push({i,winner:v.winner});
    }catch(e){out.push({i,error:e.message});}
  }
  writeFileSync(dir+"/"+process.argv[2]+".json",JSON.stringify(out));
}else{
  await Promise.all(Array.from({length:workers},(_,i)=>promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),i,process.pid])));
  const records=Array.from({length:workers},(_,i)=>JSON.parse(readFileSync(dir+"/"+i+".json"))).flat();
  const errors=records.filter(r=>r.error).map(r=>({...r,...jobs[r.i],ids:jobs[r.i].seats.map(j=>valid[j].id)}));
  const report={imported:builds.length,invalid:bad,formats:{},errors};
  for(const format of ["1v1","2v2"]){
    const played=records.filter(r=>jobs[r.i].format===format && !r.error);
    report.formats[format]={finished:played.length,covered:new Set(played.flatMap(r=>jobs[r.i].seats)).size};
  }
  writeFileSync("public/tournament-audit.json",JSON.stringify(report,null,2));
  console.log(JSON.stringify({imported:builds.length,invalid:bad.length,formats:report.formats,errors:errors.length}));
  if(bad.length||errors.length)process.exitCode=1;
}
