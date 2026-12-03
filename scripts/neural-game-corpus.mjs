// Refresh private, match-grouped training examples from completed simulator recordings.
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {existsSync,readFileSync,readdirSync,mkdirSync,writeFileSync,renameSync,createReadStream,unlinkSync,linkSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createInterface} from "node:readline";
import {gzipSync,gunzipSync} from "node:zlib";
import {restoreMatch,createTeamMatch,createStoreMatch} from "../team-match.mjs";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {isRogerMirror} from "../neural-controller.mjs";
import {publicBattle,encodeDecision,encoderVersion} from "../neural-features.mjs";
import {readDeck} from "../deck-box.mjs";
import {openStore} from "../storage.mjs";
import {game,decks} from "./sim-engine.mjs";
import {tuned} from "../public/preload-engine.mjs";
import {beforeDecision,boardEncoder,controllerKind,outcome,practicePosition} from "../game-training.mjs";
import {createGame,actor,stepBots} from "../public/engine.mjs";
import {importHistoricalSeries} from "./neural-game-archives.mjs";

const read=p=>JSON.parse(readFileSync(p));
const hash=s=>createHash("sha256").update(String(s)).digest("hex");
const reference=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
const cards=read("data/cards.json");
const roger=catalogDeck(readDeck(reference.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const tuning=read("public/tuning.json");
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const cleanType=s=>typeof s==="string"&&/^[a-z0-9_-]{1,64}$/i.test(s)?s:"other";

export function replayGame(match,events,{seed,id,source,winner,format,rogerEligible=false}){
  const rows=[],expert=[];
  for(const e of events){
    const v=match.observe();
    assert(!v.winner&&e.revision===v.revision&&e.seat===v.activePlayer,"Move sequence disagrees with recorded seat or revision");
    const index=v.legalActions.findIndex(a=>e.command?same(a.command,e.command):a.actionId===e.actionId);
    const offered=v.legalActions[index];
    // Catalog raw commands can specify valid custom prompt permutations; the rules engine validates them.
    if(!e.command)assert(offered,"Action missing from recorded legal menu");
    const controller=e.kind??controllerKind(e.controller);
    rows.push({revision:e.revision,seat:e.seat,controller,action:cleanType(e.command?.type??offered?.type),
      features:beforeDecision(v),legal:v.legalActions.length});
    if(rogerEligible&&index>=0&&v.legalActions.length>1&&(controller==="human"||controller==="astra-or-codex"||controller==="deepseek-flash")){
      expert.push({revision:e.revision,seat:e.seat,controller,choice:index,features:encodeDecision(v,publicBattle(match),encoderVersion)});
    }
    if(e.command)match.command(v.revision,e.command);
    else match.act(v.revision,offered.actionId);
  }
  assert(rows.length&&winner&&match.observe().winner===winner,"Incomplete match or terminal outcome mismatch");
  // Keep seat-swapped uses of one deal on the same side of every data split.
  return {version:1,encoder:boardEncoder,id,group:hash("deal/"+seed),source,format,winner,rows,
    expert:expert.filter(e=>outcome(winner,e.seat)===1)};
}
function browserMatch(start){
  if(start.lists){
    const [a,b]=[start.p1,start.p2].map((leader,i)=>({id:leader,leader,cards:start.lists[i]}));
    return game(a,b,start.seed,"p1",false,["p1","p2"]);
  }
  const a=decks[start.p1],b=decks[start.p2];
  if(!a||!b)throw Error("Unknown browser preload");
  return game(start.useVariant?tuned(a,tuning[start.p1]):a,b,start.seed,"p1",false,["p1","p2"]);
}
function fromSaved(initial,events,meta){
  const match=restoreMatch(initial);
  const seed=initial.seed??initial.state?.executionContext?.seed??initial.tables?.[0]?.state.executionContext.seed??meta.id;
  const format=initial.ruleset??(initial.tables?"store-2v2":"catalog-1v1");
  const list=initial.openLists;
  const lobby=list?.length===2?{seats:["p1","p2"],decks:{p1:list[0],p2:list[1]}}:initial.lobby;
  const record = replayGame(match,events,{...meta,format,seed,rogerEligible:isRogerMirror(lobby,roger,initial.optionsVersion)});
  if (meta.source.startsWith("server-")) {
    const original = initial.tables ?? [initial];
    record.recordedRulesVersions = [...new Set([
      ...original.map(table => table.startedRulesVersion ?? table.rulesVersion ?? "legacy"),
      ...events.map(event => event.rulesVersion ?? "legacy"),
    ])];
  }
  return record;
}
function liveMove(e){
  return {controller:e.controller,seat:e.seat,rulesVersion:e.entry?.rulesVersion,revision:e.revisionBefore??e.entry?.revision,
    command:e.entry?.command,actionId:e.entry?.actionId};
}
export async function refresh(root=process.env.GAME_DATA_DIR||"runtime",includeArchive=true){
  const out=join(root,"training","live-games"),dir=join(out,"matches");
  mkdirSync(dir,{recursive:true});
  const report={added:0,existing:0,incomplete:0,unusable:0,issues:[]};
  async function add(source,key,build){
    const id=hash(source+"/"+key),file=join(dir,id+".json.gz");
    if(existsSync(file)){report.existing++;return;}
    try{
      const record=await build(id);
      if(!record){report.incomplete++;return;}
      assert(record.rows.length>0&&record.rows.every(r=>r.features.length===47&&r.features.every(Number.isFinite)));
      record.rows.forEach(r=>outcome(record.winner,r.seat));
      const temp=file+"."+randomUUID()+".tmp";
      writeFileSync(temp,gzipSync(JSON.stringify(record)),{flag:"wx"});
      try{linkSync(temp,file);report.added++;}catch(e){if(e.code!=="EEXIST")throw e;report.existing++;}finally{unlinkSync(temp);}
    }catch(e){report.unusable++;if(report.issues.length<50)report.issues.push({source,id,reason:e.name+": "+String(e.message).slice(0,170)});}
  }
  const url=process.env.DATABASE_URL;
  if(url||existsSync(join(root,"table.sqlite"))){
    const db=await openStore({url,dataDir:root,poolSize:1});
    try{
      let after="";
      while(true){
        const page=await db.all("SELECT id,format FROM recordings WHERE id>? ORDER BY id LIMIT 128",after);
        if(!page.length)break;
        for(const r of page)await add("server-"+r.format,r.id,async id=>{
          const saved=JSON.parse((await db.one("SELECT initial FROM recordings WHERE id=?",r.id)).initial);
          const meta={source:"server-"+r.format,id};
          if(r.format==="browser-exhibition"){
            const g=createGame(2,saved.p1,cards,read("data/decks.json"),null,[saved.p2],saved.seed);
            const rows=saved.moves.map((m,i)=>{
              const acting=actor(g),seat="p"+(acting+1),features=practicePosition(g,acting,cards);
              assert.equal(m.seat,seat);
              const command=stepBots(g,cards);
              assert.equal(m.action,command.type);
              return {revision:i,seat,controller:"programmed",action:command.type,features};
            });
            assert.equal(g.phase,"finished");assert.equal(saved.winner,"p"+(g.winner+1));
            return {...meta,version:1,encoder:boardEncoder,format:"starter-exhibition",group:hash("deal/"+saved.seed),winner:saved.winner,rows,expert:[]};
          }
          if(r.format==="browser-preload")return replayGame(browserMatch(saved),saved.moves.map(e=>({...e,kind:e.controller})),{...meta,seed:saved.seed,format:"preload",winner:saved.winner});
          const events=(await db.all("SELECT event FROM recorded_actions WHERE recording=? ORDER BY seq",r.id)).map(x=>JSON.parse(x.event));
          const winner=events.at(-1)?.winner;
          if(!winner)return null;
          if(r.format==="practice"){
            const rows=events.filter(e=>e.seat!=="host").map((e,i)=>{
              assert(e.encoder===boardEncoder,"Legacy practice recording lacks pre-action observations");
              return {revision:i,seat:e.seat,controller:controllerKind(e.controller),action:cleanType(e.command.type),features:e.features};
            });
            return {...meta,version:1,encoder:boardEncoder,format:"practice",group:hash("deal/"+r.id),winner,rows,expert:[]};
          }
          return fromSaved(saved,events.filter(e=>e.entry).map(e=>({...liveMove(e),revision:e.revision-1})),{...meta,winner});
        });
        after=page.at(-1).id;
      }
    }finally{await db.close();}
  }
  const mcp=join(root,"mcp-recordings");
  if(existsSync(mcp))for(const file of readdirSync(mcp).filter(f=>f.endsWith(".jsonl"))){
    await add("mcp",file,id=>{
      const all=readFileSync(join(mcp,file),"utf8").trim().split("\n").map(JSON.parse);
      const [header]=all,events=all.filter(e=>e.type==="move");
      const winner=events.at(-1)?.winner;
      if(!winner)return null;
      const meta={id,source:"mcp",winner};
      if(["start","start_variant"].includes(header.name)){
        const start={...header.setup,useVariant:header.name==="start_variant"};
        return replayGame(browserMatch(start),events.map(liveMove),{...meta,seed:start.seed,format:"preload"});
      }
      return fromSaved(header.initial,events.map(e=>({...liveMove(e),revision:e.revision})),meta);
    });
  }
  const batches=join(root,"developer-runs");
  if(existsSync(batches))for(const owner of readdirSync(batches,{withFileTypes:true}).filter(e=>e.isDirectory())){
    for(const d of readdirSync(join(batches,owner.name),{withFileTypes:true}).filter(e=>e.isDirectory())){
      const base=join(batches,owner.name,d.name),path=join(base,"summary.json");
      if(!existsSync(path))continue;
      const run=read(path),cfg=run.config;
      const pending=run.results.filter(r=>!existsSync(join(dir,hash("developer/"+run.id+"/"+r.round)+".json.gz")));
      report.existing+=run.results.length-pending.length;
      if(!pending.length)continue;
      const rounds=new Map(pending.map(r=>[r.round,[]]));
      for await(const line of createInterface({input:createReadStream(join(base,"actions.ndjson")),crlfDelay:Infinity})){
        // A running batch may be appending a later round. Only indexed result rounds are complete.
        if(!line.trim())continue;
        let e;try{e=JSON.parse(line);}catch(err){if(run.status==="running")continue;throw err;}
        rounds.get(e.round)?.push(e);
      }
      for(const r of pending)await add("developer",run.id+"/"+r.round,id=>{
        const lists=cfg.seats.map(s=>s.deck);
        const first=cfg.first==="alternate"?(r.round%2?"p1":"p2"):cfg.first;
        const match=cfg.format==="1v1"?createCatalogMatch(...lists,r.seed,first,4,!!cfg.identicalOrder):
          (cfg.ruleset==="buddy" || r.tables?.length===1?createTeamMatch:createStoreMatch)(...lists,r.seed,r.round,true);
        const events=rounds.get(r.round);assert.equal(events.length,r.moves);
        return fromSaved(match.snapshot(),events.map(e=>({seat:e.actor,revision:e.revision,controller:e.version,command:e.command})),
          {id,source:"developer",winner:r.winner});
      });
    }
  }
  if(includeArchive)for(const name of readdirSync("data/training").filter(n=>/^roger-adaptive-\d+$/.test(n))){
    await add("archived-astra",name,id=>{
      const base=join("data/training",name),sched=read(join(base,"schedule.json")),g=sched.games[0];
      const list=catalogDeck(readDeck(sched.decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
      const match=createCatalogMatch(list,list,g.seed,sched.first,sched.optionsVersion);
      const recorded=gunzipSync(readFileSync(join(base,"actions.jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
      const winner=read(join(base,"analysis.json")).winner==="Astra AI"?g.astraSeat:g.astraSeat==="p1"?"p2":"p1";
      return replayGame(match,recorded.map(e=>({...e,controller:e.source==="local"?"local-ai":e.source})),
        {source:"archived-astra",id,seed:g.seed,winner,format:"catalog-1v1"});
    });
  }
  if(includeArchive)await importHistoricalSeries(add,replayGame,cards);
  const reportFile=join(out,"last-import.json"),tmp=reportFile+"."+randomUUID()+".tmp";
  writeFileSync(tmp,JSON.stringify(report,null,2));renameSync(tmp,reportFile);
  return report;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const result=await refresh(process.argv[2]);
  if(process.argv[3])writeFileSync(process.argv[3],JSON.stringify(result),{flag:"wx"});
  console.log(JSON.stringify(result));
}
