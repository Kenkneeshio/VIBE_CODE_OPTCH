// Evaluate frozen legal menus locally; only the recorded Astra move is used as a label.
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, renameSync, existsSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {loadNeuralPolicy, neuralScores} from "../neural-controller.mjs";
import {encodeDecision, publicBattle, catalogEncoder, encoderVersion, legacyEncoderVersion} from "../neural-features.mjs";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {profileFor} from "../opai-open-hand.mjs";
import {importHistoricalSeries} from "./neural-game-archives.mjs";
import {gradeChoice,rubric} from "./neural-scorecard-metrics.mjs";

const read=file=>JSON.parse(readFileSync(file));
const [job,cache]=process.argv.slice(2), work=read(job);
const save=(file,data)=>{const temp=file+"."+process.pid+".tmp";writeFileSync(temp,JSON.stringify(data));renameSync(temp,file);};
save(join(cache,"rubric.json"),rubric);
const pending=work.filter(m=>!existsSync(join(cache,m.sha+".json")));
if(!pending.length)process.exit(0);
const manifest=read("scripts/astra-exam-games.json"),wanted=new Map(manifest.map(m=>[m.archive,m]));
const cards=read("data/cards.json"),cases=[],completed=new Set();

function collect(match,events,{id,seed,winner,deck}){
  const expected=wanted.get(id);
  assert.equal(expected.group,seed);
  const profile={...profileFor(deck,cards),catalog:cards},start=cases.length;
  for(const event of events){
    const v=match.observe();
    assert.equal(v.revision,event.revision);assert.equal(v.activePlayer,event.seat);
    if(event.source==="gpt-6.2-astra"&&v.legalActions.length>1){
      const selected=v.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(event.command));
      assert(selected>=0);
      const battle=publicBattle(match),state=match.snapshot().state;
      const features=Object.fromEntries([legacyEncoderVersion,encoderVersion,catalogEncoder].map(ver=>[ver,encodeDecision(v,battle,ver)]));
      const grades=v.legalActions.map(a=>{
        const out=[];gradeChoice(v,a.command,state,profile,(k,val)=>out.push([k,Number(val)]));return out;
      });
      cases.push({id,selected,features,grades,stage:v.turn<=4?"opening":v.turn<=8?"middle":"late"});
    }
    match.command(v.revision,event.command);
  }
  assert.equal(match.observe().winner,winner);assert.equal(cases.length-start,expected.decisions);
  completed.add(id);
}
await importHistoricalSeries(async(source,key,build)=>{
  if(source==="archived-astra"&&wanted.has(key))await build(key);
},collect,cards);
for(const {archive:id} of manifest.filter(m=>/^roger-adaptive-\d+$/.test(m.archive))){
  const base=join("data/training",id),s=read(join(base,"schedule.json")),g=s.games[0];
  const deck=catalogDeck(readDeck(s.decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const events=gunzipSync(readFileSync(join(base,"actions.jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
  const winner=read(join(base,"analysis.json")).winner==="Astra AI"?g.astraSeat:g.astraSeat==="p1"?"p2":"p1";
  collect(createCatalogMatch(deck,deck,g.seed,s.first,s.optionsVersion),events,{id,seed:g.seed,winner,deck});
}
assert.equal(completed.size,manifest.length);
for(const spec of pending){
  const {model,sha256}=loadNeuralPolicy(spec.path.replace(/\.gz$/,""));
  assert.equal(sha256,spec.sha);
  const totals={},games=new Map();
  function add(key,value){const t=totals[key]??=[0,0];t[0]+=value;t[1]++;}
  const version=model.encoderVersion??legacyEncoderVersion;
  for(const {id,selected,features,grades,stage} of cases){
    const scores=neuralScores(model,features[version]),high=Math.max(...scores),best=scores.indexOf(high);
    const correct=Number(selected===best),loss=high+Math.log(scores.reduce((sum,s)=>sum+Math.exp(s-high),0))-scores[selected];
    const game=games.get(id)??[0,0,0];game[0]+=correct;game[1]+=loss;game[2]++;games.set(id,game);
    add("agreement-"+stage,correct);
    for(const [key,value] of grades[best])add("choice-"+key,value);
  }
  for(const [correct,loss,n] of games.values()){add("agreement",correct/n);add("logLoss",loss/n);}
  save(join(cache,sha256+".json"),{sha:sha256,totals});
}
