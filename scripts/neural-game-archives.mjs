import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,existsSync,readdirSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {isRogerMirror} from "../neural-controller.mjs";

const root="data/training/";
const read=file=>JSON.parse(readFileSync(file,"utf8"));
const unpack=file=>gunzipSync(readFileSync(file)).toString();

// Assign one whole deal per five in each leader group to the external-teacher audit.
export function externalAuditDeals(games){
  const byLeader=new Map(),chosen=new Set();
  for(const {leader,seed} of games){
    if(!byLeader.has(leader))byLeader.set(leader,new Set());
    byLeader.get(leader).add(seed);
  }
  const rank=seed=>createHash("sha256").update("external-teacher-audit/"+seed).digest("hex");
  for(const group of byLeader.values()){
    const sorted=[...group].sort((a,b)=>rank(a).localeCompare(rank(b)));
    for(const seed of sorted.slice(0,Math.floor(sorted.length/5)))chosen.add(seed);
  }
  return chosen;
}

// Read the large move logs only when a game from that series is missing.
export async function importHistoricalSeries(add,replay,cards){
  const prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
  const cohorts=readdirSync(root).filter(name=>existsSync(root+name+"/schedule.json")).sort();
  for(const cohort of cohorts){
    const base=root+cohort+"/";
    const schedule=read(base+"schedule.json");
    if(!schedule.neuralCheckpoint)continue;
    const source=schedule.provider==="local"?"archived-local-benchmark":schedule.provider==="openrouter"?"archived-openrouter":"archived-astra";
    if(source==="archived-astra")assert.equal(schedule.model,"gpt-6.2-astra");
    const audit=schedule.auditSeeds?new Set(schedule.auditSeeds):source==="archived-openrouter"?externalAuditDeals(schedule.games):null;
    const summary=existsSync(base+"results.json")?read(base+"results.json"):null;
    const reference=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
    const roger=catalogDeck(readDeck(reference.text,cards,prints,ids));
    for(const [i,g] of schedule.games.entries()){
      const file=base+"game-"+(i+1)+".result.json";
      const results=summary??(existsSync(file)?read(file):null);
      if(!results)continue;
      assert.equal(results.modelSha256,schedule.policySha256);
      assert.equal(results.opponent,schedule.model);assert.equal(results.effort,schedule.reasoning);
      const game=summary?results.games[i]:results.games[0];
      assert.equal(game.game,i+1);assert.equal(game.seed,g.seed);
      await add(source,cohort+"/"+(i+1),id=>{
        const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids));
        const match=createCatalogMatch(deck,deck,g.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
        const events=unpack(base+"game-"+(i+1)+".jsonl.gz").trim().split("\n").map(JSON.parse);
        const rogerEligible=isRogerMirror({seats:["p1","p2"],decks:{p1:deck,p2:deck}},roger,schedule.optionsVersion);
        return replay(match,events,{id,seed:g.seed,source,deck,teacher:schedule.model,teacherAudit:audit?.has(g.seed),winner:game.winnerSeat,
          format:"catalog-1v1",effort:schedule.reasoning,rogerEligible});
      });
    }
  }
  for(const series of ["astra-mirror-30","random-rematch-10","opai-astra-10-v2","roger-astra-three"]){
    const original=series==="astra-mirror-30",individual=series==="roger-astra-three";
    const schedule=read(original?"scripts/astra-mirror-30.json":root+series+"/schedule.json");
    const results=individual?null:read(original?root+"astra-mirror-results.json":root+series+"/results.json").games;
    let allMoves;
    for(const [index,g] of schedule.games.entries()){
      await add("archived-astra",series+"/"+(index+1),id=>{
        const list=schedule.decks.find(d=>d.leader===g.leader);
        const deck=catalogDeck(readDeck(list.text,cards,prints,ids));
        const match=createCatalogMatch(deck,deck,g.seed,schedule.first??"coin",schedule.optionsVersion??1);
        let events,winner;
        if(individual){
          const record=JSON.parse(unpack(root+series+"/game-"+(index+1)+".json.gz"));
          assert.equal(record.game,index+1);
          events=record.actions;winner=record.winner;
        }else{
          allMoves??=unpack(original?root+"astra-mirror-30.jsonl.gz":root+series+"/decisions.jsonl.gz").trim().split("\n").map(JSON.parse);
          events=allMoves.filter(e=>(e.game??(e.match-1))===index);
          const result=results.find(row=>(row.game??(row.match-1))===index);
          assert.equal(events.length,result.revision??result.actions);
          winner=result.winner;
          if(winner==null)return null;
          if(!["p1","p2"].includes(winner)){
            assert(["Astra","Astra AI","Local","OPAI"].includes(winner),"Unknown historical winner");
            winner=winner.startsWith("Astra")?g.astraSeat:g.astraSeat==="p1"?"p2":"p1";
          }
        }
        function* moves(){
          for(const e of events){
            let command=e.command;
            // v1 Counters always powered the current attack target, including when
            // an old client submitted a different recipient. See audit-player-choices.
            if(!schedule.optionsVersion && command.type==="USE_COUNTER")
              command={...command,counterTargetInstanceId:match.snapshot().state.turn.battle.targetInstanceId};
            yield {...e,command,controller:e.source==="local"?"local-ai":e.source};
          }
        }
        return replay(match,moves(),{id,seed:g.seed,source:"archived-astra",deck,winner,format:"catalog-1v1"});
      });
    }
  }
}
