import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,readFileSync,readdirSync,rmSync,mkdirSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {beforeDecision,browserCapture,practicePosition,boardEncoder,outcome} from "../game-training.mjs";
import {refresh} from "../scripts/neural-game-corpus.mjs";
import {game,decks} from "../scripts/sim-engine.mjs";
import {createBuddyMatch} from "../buddy-match.mjs";
import {readDeck} from "../deck-box.mjs";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {openStore} from "../storage.mjs";
import {createGame,move,actor,stepBots} from "../engine.mjs";

const read=file=>JSON.parse(readFileSync(new URL("../"+file,import.meta.url)));
const cards=read("data/cards.json"), prints=read("data/oppp-print-codes.json");
const asDeck=d=>catalogDeck(readDeck(d.text,cards,prints,new Set(Object.keys(cards))));

test("value features contain public counts, shared four-seat context and seat-relative labels",()=>{
  const base={activePlayer:"B1",turnPlayer:"A1",turn:21,format:"2v2",phase:"COUNTER_STEP",
    players:["A1","B1","A2","B2"].map((seat,i)=>({seat,lifeCount:i,board:[]}))};
  base.self=base.players[1];
  const f=beforeDecision(base);assert.equal(f.length,47);assert.equal(f[18],3/6);
  base.players[0].hand=[{cardNumber:"secret"}];base.players[3].hand=[{cardNumber:"other"}];
  assert.deepEqual(beforeDecision(base),f);
  assert.equal(outcome("Team B","B2"),1);assert.equal(outcome("Team B","A1"),0);
});

test("complete browser replays, SQL catalog and practice, Buddy MCP and developer games enter corpus once",async t=>{
  const root=mkdtempSync(join(tmpdir(),"opai-corpus-"));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const db=await openStore({dataDir:root});
  async function save(id,format,init,events=[]){
    await db.all("INSERT INTO recordings(id,owner,format,started,initial) VALUES(?,?,?,?,?)",id,"owner-test",format,1,JSON.stringify(init));
    for(const event of events)await db.all("INSERT INTO recorded_actions(recording,at_ms,event) VALUES(?,?,?)",id,1,JSON.stringify(event));
  }
  const [a,b]=Object.values(decks);
  const preload=game(a,b,"browser-proof","p1",false,["p1","p2"]);
  const moves=[];
  while(!preload.observe().winner&&moves.length<2000){
    const v=preload.observe();await preload.bot();moves.push({revision:v.revision,seat:v.activePlayer,actionId:preload.trace.at(-1).actionId,controller:"local-ai"});
  }
  const browser=browserCapture({game:"1-2-3-4",seed:"browser-proof",p1:a.leader,p2:b.leader,lists:[a.cards,b.cards],useVariant:false,moves,winner:preload.observe().winner});
  assert.throws(()=>browserCapture({...browser,lists:[{},{}]}),/lists/);
  await save("browser","browser-preload",browser);
  const practiceDecks=read("data/decks.json"),ex=createGame(2,"ST01-001",cards,practiceDecks,null,["random"],1802);
  const exMoves=[];
  while(ex.phase!=="finished"&&exMoves.length<2500)exMoves.push({seat:"p"+(actor(ex)+1),action:stepBots(ex,cards).type});
  await save("ex","browser-exhibition",browserCapture({game:"0-1-2-3",format:"starter-exhibition",seed:1802,p1:"ST01-001",
    p2:"random",moves:exMoves,winner:"p"+(ex.winner+1)}));
  await save("forged","browser-preload",{...browser,winner:browser.winner==="p1"?"p2":"p1"});
  const presets=read("public/buddy-decks.json").map(asDeck),m=createBuddyMatch(presets.slice(0,4),"buddy-proof");
  const start=JSON.parse(JSON.stringify(m.snapshot()));
  const mcp=[{type:"start",name:"start_team",setup:{seed:"buddy-proof"},initial:start}];
  while(!m.observe().winner&&mcp.length<3000){
    const v=m.observe();m.bot();mcp.push({type:"move",revision:v.revision,seat:v.activePlayer,controller:"local-ai",
      entry:m.trace.at(-1),winner:m.observe().winner});
  }
  mkdirSync(join(root,"mcp-recordings"));
  writeFileSync(join(root,"mcp-recordings","buddy.jsonl"),mcp.map(e=>JSON.stringify(e)).join("\n"));
  const g=createGame(2,"ST01-001",cards,read("data/decks.json"));
  const practiceStart=structuredClone(g),practice=[];
  const capture=(seat,command)=>practice.push({seat:"p"+(seat+1),command,controller:seat===0?"human-browser":"local-ai",encoder:boardEncoder,features:practicePosition(g,seat,cards)});
  for(const type of ["keep","end","forfeit"])move(g,{type},cards,capture);
  practice.at(-1).winner="p2";await save("practice","practice",practiceStart,practice);
  const roger=asDeck(read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger"));
  const c=createCatalogMatch(roger,roger,"catalog-proof","p1"),init=structuredClone(c.snapshot());const events=[];
  while(!c.observe().winner&&events.length<3000){
    const v=c.observe();c.bot(true,undefined,false,false,false,false,0);
    events.push({revision:c.snapshot().revision,seat:v.activePlayer,controller:"human-browser",entry:c.trace.at(-1),winner:c.observe().winner});
  }
  await save("catalog","1v1",init,events);
  await save("unfinished","1v1",init,events.slice(0,1));
  const dev=join(root,"developer-runs","owner","batch");mkdirSync(dev,{recursive:true});
  writeFileSync(join(dev,"actions.ndjson"),events.map((e,i)=>JSON.stringify({round:1,revision:i,actor:e.seat,version:"Opai20261130v6.20",command:e.entry.command})).join("\n"));
  writeFileSync(join(dev,"summary.json"),JSON.stringify({id:"dev-proof",status:"complete",config:{format:"1v1",first:"p1",seats:[{deck:roger},{deck:roger}]},
    results:[{round:1,seed:"catalog-proof",winner:c.observe().winner,moves:events.length}]}));
  await db.close();
  const result=await refresh(root,false);
  assert.equal(result.added,6,JSON.stringify(result));assert.equal(result.unusable,1);assert.equal(result.incomplete,1);
  const later=await openStore({dataDir:root});
  for(const e of events.slice(1))await later.all("INSERT INTO recorded_actions(recording,at_ms,event) VALUES(?,?,?)","unfinished",2,JSON.stringify(e));
  await later.close();
  const next=await refresh(root,false);assert.equal(next.existing,6);assert.equal(next.added,1);assert.equal(next.incomplete,0);
  const path=join(root,"training","live-games","matches");
  const corpus=readdirSync(path).map(n=>JSON.parse(gunzipSync(readFileSync(join(path,n)))));
  const catalog=corpus.find(g=>g.source==="server-1v1"),developer=corpus.find(g=>g.source==="developer");
  assert.equal(catalog.group,developer.group);
  assert.deepEqual(catalog.recordedRulesVersions,[init.rulesVersion]);
  assert.equal(developer.recordedRulesVersions,undefined);
  assert(catalog.expert.length>0);assert.equal(developer.expert.length,0);
  const recordedPractice=corpus.find(g=>g.format==="practice");
  assert.deepEqual(new Set(recordedPractice.rows.map(r=>r.controller)),new Set(["human","programmed"]));
  assert.deepEqual(recordedPractice.rows.map(r=>r.seat),practice.map(e=>e.seat));
  assert.equal(corpus.find(g=>g.format==="starter-exhibition").rows.length,exMoves.length);
  assert.equal(corpus.find(g=>g.format==="buddy").rows.length,mcp.length-1);
  assert(corpus.every(g=>g.rows.every(r=>r.features.length===47)));
});
