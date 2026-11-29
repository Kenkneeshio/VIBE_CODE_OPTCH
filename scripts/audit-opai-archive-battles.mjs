import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cpus} from "node:os";
import {performance} from "node:perf_hooks";
import {isDeepStrictEqual} from "node:util";
import {catalogDeck,createCatalogMatch,hydrate,localAIVersion} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(p));
const s=load("scripts/astra-mirror-30.json"),cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json");
const rows=gunzipSync(readFileSync("data/training/astra-mirror-30.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
const times=[],disagreements={},battles=[],ids=new Set(Object.keys(cards));
let astraChoices=0,equivalent=0,worst={ms:-1},widest={branching:0};
for(const [i,g] of s.games.entries()){
  const d=catalogDeck(readDeck(s.decks.find(x=>x.leader===g.leader).text,cards,prints,ids));
  const m=createCatalogMatch(d,d,g.seed,"coin",1);
  let open;
  for(const row of rows.filter(r=>r.game===i)){
    const v=m.observe(),cmd=row.command;
    if(row.source==="gpt-6.2-astra" && v.legalActions.length>1){
      const fork=hydrate(structuredClone(m.snapshot())),start=performance.now();
      fork.bot(true,undefined,true);
      const ms=performance.now()-start,point={game:i+1,revision:v.revision,branching:v.legalActions.length,ms};
      times.push(ms);if(ms>worst.ms)worst=point;if(point.branching>widest.branching)widest=point;
      astraChoices++;
      const normalize=c=>{
        const copy={...c};delete copy.promptId;
        for(const field of ["cardInstanceId","attackerInstanceId"]){
          if(!copy[field])continue;
          const card=[...v.self.hand,v.self.leader,...v.self.board].find(card=>card.instanceId===copy[field]);
          if(!card)continue;
          const {instanceId,attachedDon,...visible}=card;
          copy[field]=visible;
        }
        return copy;
      };
      const opai=fork.trace.at(-1).command;
      if(isDeepStrictEqual(normalize(opai),normalize(cmd)))equivalent++;
      else{const key=cmd.type+" / "+opai.type;disagreements[key]=(disagreements[key]??0)+1;}
    }
    if(cmd.type==="DECLARE_ATTACK"){
      const target=[v.opponent.leader,...v.opponent.board].find(c=>c.instanceId===cmd.targetInstanceId);
      open={game:i+1,revision:v.revision,attacker:row.source,defender:row.seat==="p1"?1:0,
        target:target.instanceId,leader:target.instanceId===v.opponent.leader.instanceId,
        startingLife:v.opponent.lifeCount,counters:[],blocked:false};
    }
    if(open && cmd.type==="DECLARE_BLOCKER")open.blocked=true;
    if(open && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(cmd.type)){
      const card=v.self.hand.find(c=>c.instanceId===cmd.cardInstanceId);
      open.counters.push({card:card.cardNumber,symbol:cmd.type==="USE_COUNTER"?card.counter:0,revision:v.revision});
    }
    const legacy=cmd.type==="USE_COUNTER"?{...cmd,counterTargetInstanceId:m.snapshot().state.turn.battle.targetInstanceId}:cmd;
    m.command(row.revision,legacy);
    const state=m.snapshot().state;
    if(open && (!state.turn.battle || state.winner!=null)){
      const target=state.players[open.defender];
      const retained=open.leader?target.life.length>=open.startingLife && state.winner!==1-open.defender:
        target.characters.some(c=>c?.instanceId===open.target);
      battles.push({...open,retained});open=undefined;
    }
  }
}
const players={};
for(const source of ["local","gpt-6.2-astra"]){
  const all=battles.filter(b=>b.attacker===source);
  const saved=all.filter(b=>b.retained && b.counters.length && !b.blocked);
  const spent=saved.flatMap(b=>b.counters);
  players[source]={attacks:all.length,blocked:all.filter(b=>b.blocked).length,
    targetLostLifeOrRemoved:all.filter(b=>!b.retained).length,unblockedAttacksStoppedWithCounters:saved.length,
    defendingSymbolPowerOnThoseStops:spent.reduce((sum,c)=>sum+c.symbol,0),
    defendingEventCardsOnThoseStops:spent.filter(c=>c.symbol===0).length,
    paidCounterButTargetStillLost:all.filter(b=>!b.retained && b.counters.length).length,
    examples:saved.slice(0,3)};
}
times.sort((a,b)=>a-b);
const result={policy:localAIVersion,archive:"astra-mirror-30",games:s.games.length,astraChoices,equivalent,disagreements,
  byAttackingController:players,latency:{hardware:cpus()[0].model.trim(),node:process.version,samples:times.length,
    p50ms:times[Math.floor(times.length*.5)],p95ms:times[Math.floor(times.length*.95)],worst,widest}};
writeFileSync("data/training/opai-archive-battle-audit.json",JSON.stringify(result,null,2)+"\n");
console.log({astraChoices,equivalent,battles:battles.length,widest});
