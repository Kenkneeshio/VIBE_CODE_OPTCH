import {inspectOpportunity} from "../opai-deck-rubric.mjs";
import {profileFor} from "../opai-open-hand.mjs";
import {updateRoundRubric,coachingWeights} from "./roger-rubric-history.mjs";
import {reviewDecisions,observedPosition} from "../astra-observer.mjs";
import {askDesktop} from "../codex-app-server.mjs";
import {tmpdir} from "node:os";
import {readFileSync,writeFileSync,mkdirSync,existsSync,renameSync} from "node:fs";
import {gzipSync,gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {learningPosition} from "../opai-roger-learning.mjs";

const read=p=>JSON.parse(readFileSync(p));
const save=(p,b)=>{writeFileSync(p+".tmp",b);renameSync(p+".tmp",p);};
const template=read("data/training/roger-adaptive-01/schedule.json");
const cards=read("data/cards.json");
const deck=catalogDeck(readDeck(template.decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const version=n=>"Opai20261130v6."+(8+n);
const archive=v=>"data/policies/"+v+".json.gz";
const plain=x=>JSON.parse(JSON.stringify(x));
const team=(s,seat)=>s.players[seat==="p1"?0:1];
function nextEngineVersion(policy,round){
  if(round<=10)return version(round);
  const match=/^(Opai\d{8}v\d+\.)(\d+)$/.exec(policy.version);
  let minor=Number(match[2])+1;
  while(existsSync(archive(match[1]+minor)))minor++;
  return match[1]+minor;
}
function rollout(snapshot,first,policy,seat){
  const m=hydrate(structuredClone(snapshot));m.command(snapshot.revision,first);
  let view=m.observe(),steps=0;
  const rolloutPolicy={...policy,legalMoveSearch:false};
  while(!view.winner && steps++<220)view=m.bot(true,rolloutPolicy);
  if(!view.winner)return null;
  const state=m.snapshot().state,win=view.winner===seat;
  const victor=team(state,view.winner);
  // Compare terminal result first, then remaining Life in games with the same winner.
  return (win?1:-1)*(10+victor.life.length);

}
async function train(round,path,schedule,policy){
  const rows=readFileSync(".cache/"+path+"/0.jsonl","utf8").trim().split("\n").map(JSON.parse);
  const m=createCatalogMatch(deck,deck,schedule.games[0].seed,"p1",3);
  const astra=schedule.games[0].astraSeat,lessons={...policy.rogerLessons},added=[],observations=[];
  // Review OPAI's committed decisions in batches, independently of the opposing seat.
  if(round>=5){
    const noteFile="data/training/"+path+"/observer-notes.json";
    const notes=existsSync(noteFile)?read(noteFile):[];
    const reviewer=createCatalogMatch(deck,deck,schedule.games[0].seed,"p1",3);
    const pending=[];
    for(const row of rows){
      const view=reviewer.observe();
      if(row.source==="local" && view.legalActions.length>1 && !notes.some(n=>n.revision===row.revision)){
        pending.push(observedPosition(view,row.command,row.shortTerm,structuredClone(reviewer.snapshot().state.turn.battle)));
      }
      reviewer.command(row.revision,row.command);
    }
    for(let i=0;i<pending.length;i+=4){
      const batch=pending.slice(i,i+4);
      const ask=prompt=>askDesktop(process.env.CODEX_APP_RUNTIME_CLI_PATH || process.env.GAME_CODEX_BIN,schedule.model,prompt,tmpdir(),false);
      notes.push(...await reviewDecisions(batch,ask));
      save(noteFile,JSON.stringify(notes,null,2));
    }
    for(const n of notes)rows[n.revision].observerNote=n;
  }
  const focus=coachingWeights(round),profile={...profileFor(deck,cards),catalog:cards};
  let compared=0,matched=0;
  for(const row of rows){
    const v=m.observe();
    assert.equal(v.revision,row.revision);assert.equal(v.activePlayer,row.seat);
    if(row.source===schedule.model || (row.observerNote && row.observerNote.recommended!==row.observerNote.played)){
      const coached=row.source==="local",index=coached?row.observerNote.recommended:row.index;
      const suggested=v.legalActions[index].command,note=coached?row.observerNote.note:row.reason;
      const snapshot=m.snapshot(),b=hydrate(structuredClone(snapshot));b.bot(true,policy,true);
      const previous=b.trace.at(-1),position=learningPosition(v,snapshot.state.turn.battle);
      if(!coached)compared++;
      if(JSON.stringify(previous.command)===JSON.stringify(suggested)){if(!coached)matched++;}
      else if(position){
        const use=position.actionKey(suggested),insteadOf=position.actionKey(previous.command);
        if(use && insteadOf && use!==insteadOf && !lessons[position.key]){
          const before=rollout(snapshot,previous.command,policy,row.seat),after=rollout(snapshot,suggested,policy,row.seat);
          const actualChecks=inspectOpportunity(v,previous.command,snapshot.state,profile);
          const proposedChecks=inspectOpportunity(v,suggested,snapshot.state,profile);
          const tradeoffs=proposedChecks.flatMap(check=>{
            const old=actualChecks.find(c=>c.id===check.id);
            return old && old.quality!==check.quality?[{category:check.id,delta:check.quality-old.quality}]:[];
          });
          const rubricDelta=tradeoffs.reduce((sum,c)=>sum+focus[c.category]*c.delta,0);
          observations.push({tradeoffs,rubricDelta,revision:v.revision,turn:v.turn,before,after,previous:previous.command,suggested,coached});
          if(before!==null && after!==null && (after>before && (after>0 || after-before>=2) || after===before && after>0 && rubricDelta>0)){
            const lesson={insteadOf,use,summary:note,round,revision:v.revision};
            const probe={...policy,...(round>=6?{legalMoveSearch:true}:{}),rogerLessons:{...lessons,[position.key]:lesson}};
            const audit=hydrate(structuredClone(snapshot));audit.bot(true,probe,true);
            if(position.actionKey(audit.trace.at(-1).command)===use){
              lessons[position.key]=lesson;
              added.push({turn:v.turn,revision:v.revision,previous:previous.shortTerm,selected:v.legalActions[index].summary,coached,why:note,before,after,tradeoffs,rubricDelta});
            }
          }
        }
      }
    }
    m.command(v.revision,row.command);
  }
  const final=m.observe();assert.ok(final.winner,"Training requires a completed game");
  const next={...policy,version:nextEngineVersion(policy,round),rogerLessons:lessons,...(round>=6?{legalMoveSearch:true}:{})};
  save(archive(next.version),gzipSync(JSON.stringify(next)));
  const status=read(".cache/"+path+"/status.json")[0],s=m.snapshot().state;
  const result={round,version:policy.version,nextVersion:next.version,first:status.first,winner:status.winner,turn:final.turn,actions:rows.length,compared,matched,added,observations,
    final:Object.fromEntries(["p1","p2"].map(seat=>{const p=team(s,seat);return [seat===astra?"Astra":"OPAI",{life:p.life.length,hand:p.hand.length,board:p.characters.filter(Boolean).length}]}))};
  save("data/training/"+path+"/actions.jsonl.gz",gzipSync(rows.map(x=>JSON.stringify(x)).join("\n")+"\n"));
  save("data/training/"+path+"/analysis.json",JSON.stringify(result,null,2));
  console.log(JSON.stringify({...result,observations:observations.length}));
}
const through=Number(process.argv[2]??10);
assert.ok(Number.isSafeInteger(through) && through>=1 && through<=99,"Specify the last training game (1-99).");
for(let round=1;round<=through;round++){
  const suffix=String(round).padStart(2,"0"),path="roger-adaptive-"+suffix,dir="data/training/"+path;
  if(existsSync(dir+"/analysis.json")){
    if(!existsSync(dir+"/deck-rubric.json") || round===through)updateRoundRubric(round);
    continue;
  }
  const previous=round===1?version(0):read("data/training/roger-adaptive-"+String(round-1).padStart(2,"0")+"/analysis.json").nextVersion;
  const raw=gunzipSync(readFileSync(archive(previous))),policy=JSON.parse(raw);
  const schedule={...template,version:policy.version,policySha256:createHash("sha256").update(raw).digest("hex"),games:[{seed:"roger-adaptive-nov30-"+suffix,astraSeat:round%2?"p1":"p2",leader:"OP13-003"}]};
  mkdirSync(dir,{recursive:true});
  if(existsSync(dir+"/schedule.json"))assert.deepEqual(read(dir+"/schedule.json"),schedule);else save(dir+"/schedule.json",JSON.stringify(schedule));
  if(!existsSync(".cache/"+path+"/status.json") || !read(".cache/"+path+"/status.json")[0].winner){
    const res=spawnSync(process.execPath,["scripts/random-rematch.mjs",path],{stdio:"inherit"});
    if(res.status!==0)throw Error("Match runner stopped in round "+round);
  }
  await train(round,path,schedule,policy);
  updateRoundRubric(round);
}
