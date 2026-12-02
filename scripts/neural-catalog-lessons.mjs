import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {catalogEncoder,encodeDecision,publicBattle} from "../neural-features.mjs";
import {importHistoricalSeries} from "./neural-game-archives.mjs";

const read=p=>JSON.parse(readFileSync(p));
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const seen=new Set(),rows=[],sources=[],audit=[],skipped=[];
const digest=s=>createHash("sha256").update(s).digest("hex");
const originalAudit=new Map(read("data/training/catalog-astra-medium-three/schedule.json").games.map((game,i)=>[game.seed,i===1]));
function capture(match,events,{seed,winner,id,effort="low",teacher="gpt-6.2-astra",teacherAudit}){
  if(seen.has(id))return;
  const examples=[];
  for(const e of events){
    const v=match.observe();
    assert.equal(v.revision,e.revision);assert.equal(v.activePlayer,e.seat);
    if(e.source===teacher && v.legalActions.length>1){
      const choice=v.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(e.command));
      assert(choice>=0,`Archived teacher action missing from the legal menu at revision ${v.revision}`);
      const attacks=v.legalActions.map((action,index)=>({command:action.command,index})).filter(a=>a.command.type==="DECLARE_ATTACK");
      const leaderAttacks=attacks.filter(a=>a.command.targetInstanceId===v.opponent.leader.instanceId).map(a=>a.index);
      const characterAttacks=attacks.filter(a=>a.command.targetInstanceId!==v.opponent.leader.instanceId).map(a=>a.index);
      const targets=leaderAttacks.length && characterAttacks.length ? {leaderAttacks,characterAttacks} : {};
      examples.push({teacher,archive:id,group:seed,revision:v.revision,choice,...targets,features:encodeDecision(v,publicBattle(match),catalogEncoder)});
    }
    match.command(v.revision,e.command);
  }
  assert.equal(match.observe().winner,winner);
  if(!examples.length)return;
  seen.add(id);
  const hold=teacherAudit??originalAudit.get(seed)??(Number.parseInt(digest("catalog-lesson-audit/"+seed).slice(0,8),16)%5===0);
  (hold?audit:rows).push(...examples);
  sources.push({teacher,group:seed,archive:id,effort,split:hold?"audit":"fit",decisions:examples.length});
}
await importHistoricalSeries(async (source,key,build)=>{
  if(!["archived-astra","archived-openrouter"].includes(source))return;
  if(process.argv.includes("--before-karoo") && key.startsWith("karoo-mirror-20261201-"))return;
  try{await build(key);}catch(e){skipped.push({archive:key,reason:e.message});}
},capture,cards);
for(const series of readdirSync("data/training").filter(s=>/^roger-adaptive-\d+$/.test(s)).sort()){
  const base=join("data/training",series),s=read(join(base,"schedule.json")),g=s.games[0];
  const deck=catalogDeck(readDeck(s.decks[0].text,cards,prints,ids));
  const archive=gunzipSync(readFileSync(join(base,"actions.jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
  const winner=read(join(base,"analysis.json")).winner==="Astra AI"?g.astraSeat:g.astraSeat==="p1"?"p2":"p1";
  capture(createCatalogMatch(deck,deck,g.seed,s.first,s.optionsVersion),archive,{seed:g.seed,winner,id:series});
}
assert(!skipped.length,"Teacher replay verification failed: "+JSON.stringify(skipped));
assert(sources.filter(s=>s.split==="fit").length>=24 && audit.length);
assert.equal(sources.filter(s=>s.archive.startsWith("catalog-astra-medium-three/") && s.effort==="medium").length,3);
writeFileSync(process.argv[2],JSON.stringify({encoderVersion:catalogEncoder,sources:sources.filter(s=>s.split==="fit"),rows}),{flag:"wx"});
writeFileSync(process.argv[2]+".audit",JSON.stringify({encoderVersion:catalogEncoder,sources:sources.filter(s=>s.split==="audit"&&s.teacher==="gpt-6.2-astra"),rows:audit.filter(r=>r.teacher==="gpt-6.2-astra")}),{flag:"wx"});
writeFileSync(process.argv[2]+".deepseek-audit",JSON.stringify({encoderVersion:catalogEncoder,sources:sources.filter(s=>s.split==="audit"&&s.teacher!=="gpt-6.2-astra"),rows:audit.filter(r=>r.teacher!=="gpt-6.2-astra")}),{flag:"wx"});
console.log(JSON.stringify({games:sources.length,fitGames:sources.filter(s=>s.split==="fit").length,fitChoices:rows.length,auditChoices:audit.length,skipped}));
