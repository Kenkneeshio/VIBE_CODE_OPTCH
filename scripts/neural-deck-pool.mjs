import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {catalogDeck} from "../catalog-game.mjs";
import {readDeck,eligibleForLeader} from "../deck-box.mjs";

const read=p=>JSON.parse(readFileSync(p));
const hash=s=>createHash("sha256").update(s).digest("hex");
export function buildPool(allCards=false){
  const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),keys=new Set(Object.keys(cards));
  const decks=new Map(),rejected=[];
  function add(text,source){
    try{
      const d=catalogDeck(readDeck(text,cards,prints,keys));
      const id=hash(JSON.stringify([d.leader,Object.entries(d.cards).sort()]));
      if(decks.has(id))decks.get(id).sources.push(source);
      else decks.set(id,{...d,id,sources:[source]});
    }catch(e){rejected.push({source,error:e.message});}
  }
  for(const file of ["preloaded","archive","tournament","buddy"])
    for(const [i,d] of read("public/"+file+"-decks.json").entries())add(d.text,file+"/"+i);
  for(const d of Object.values(read("data/decks.json")))
    add(["1x"+d.leader,...Object.entries(d.cards).map(([id,n])=>n+"x"+id)].join("\n"),"starter/"+d.leader);
  const sqlite=join(process.env.GAME_DATA_DIR||"runtime","table.sqlite");
  if(existsSync(sqlite)){
    const db=new DatabaseSync(sqlite,{readOnly:true});
    try{for(const d of db.prepare("SELECT id,list FROM saved_decks").iterate())add(d.list,"saved/"+d.id);}finally{db.close();}
  }
  if (!allCards) return {decks:[...decks.values()],rejected};
  const competitiveCount=decks.size;
  const leaders=Object.values(cards).filter(c=>c.kind==="LEADER");
  const remaining=new Set([...keys].filter(id=>cards[id].kind!=="LEADER"));
  let pass=0;
  do {
    const prior=remaining.size;
    for(const leader of leaders){
      const pool=Object.values(cards).filter(c=>eligibleForLeader(leader.id,c,cards));
      // Keep coverage lists playable: multiple copies, a curve and early Characters.
      const order=new Map(pool.map(c=>[c.id,hash(leader.id+"/"+pass+"/"+c.id)]));
      const sorted=pool.sort((a,b)=>order.get(a.id).localeCompare(order.get(b.id)));
      const fresh=sorted.filter(c=>remaining.has(c.id));
      if(!fresh.length && pass) continue;
      const picks=fresh.slice(0,22);
      const filler=[...sorted].sort((a,b)=>Number(b.kind==="CHARACTER")-Number(a.kind==="CHARACTER") || Math.abs(a.cost-3)-Math.abs(b.cost-3));
      for(const card of filler){
        if(picks.length>=25)break;
        if(!picks.includes(card))picks.push(card);
      }
      if(picks.length<25)throw Error("Insufficient legal cards for "+leader.id);
      const text=["1x"+leader.id,...picks.map(c=>"2x"+c.id)].join("\n");
      const priorErrors=rejected.length;
      add(text,"catalog-coverage/"+leader.id+"/"+pass);
      if(rejected.length!==priorErrors)throw Error(rejected.at(-1).error);
      picks.forEach(c=>remaining.delete(c.id));
    }
    if(remaining.size && remaining.size===prior)throw Error("Unseated cards: "+[...remaining].join(","));
    pass++;
  } while(remaining.size);
  return {decks:[...decks.values()],competitiveCount,catalogCards:keys.size,rejected};
}
// Each cycle seats every distinct list once before scheduling any repeat.
export function schedule(pool,seed,offset,count){
  const orders=new Map();
  function seat(n){
    const cycle=Math.floor(n/pool.decks.length);
    if(!orders.has(cycle))orders.set(cycle,pool.decks.map((d,i)=>[hash(seed+"/"+cycle+"/"+d.id),i]).sort().map(x=>x[1]));
    return orders.get(cycle)[n%pool.decks.length];
  }
  return Array.from({length:count},(_,i)=>[seat(2*(offset+i)),seat(2*(offset+i)+1)]);
}
export function tournamentSchedule(pool,seed,offset,count,field=4){
  if(field<4||field%2||count%(field*6)||pool.decks.length<field)throw Error("Incomplete tournament field");
  const entrants=schedule(pool,seed+"-tournament",Math.floor(offset/24)*2,count/12).flat();
  if(pool.competitiveCount && field===4){
    // Two coverage lists and two competitive lists per pod, without repetition in each cycle.
    const cut=pool.competitiveCount, pods=count/24, start=Math.floor(offset/24);
    const coverage=schedule({decks:pool.decks.slice(cut)},seed+"-coverage",start,pods);
    const competitive=schedule({decks:pool.decks.slice(0,cut)},seed+"-competitive",start,pods);
    entrants.splice(0,entrants.length,...coverage.flatMap(([a,b],i)=>[cut+a,competitive[i][0],cut+b,competitive[i][1]]));
  }
  const tables=[],events=[];
  const circle=Array.from({length:field},(_,i)=>i),rounds=[];
  for(let stage=0;stage<3;stage++){
    rounds.push(circle.slice(0,field/2).map((slot,i)=>[slot,circle[field-1-i]]));
    circle.splice(1,0,circle.pop());
  }
  for(let pod=0;pod<count/(field*6);pod++){
    const roster=entrants.slice(field*pod,field*(pod+1));
    for(let i=1;i<field;i++)while(roster.slice(0,i).includes(roster[i]))roster[i]=(roster[i]+1)%pool.decks.length;
    for(let stage=0;stage<3;stage++)for(let meeting=0;meeting<4;meeting++)for(const pair of rounds[stage]){
      const seats=meeting%2?[...pair].reverse():pair;
      tables.push(seats.map(i=>roster[i]));
      events.push({pod,stage:stage+1,meeting:meeting+1,seats});
    }
  }
  return {tables,events};
}
export function scoreTournaments(manifest){
  const {results,deckSchedule,tournaments}=manifest;
  if(results.length!==tournaments.length||new Set(results.map(r=>r.game)).size!==results.length)throw Error("Incomplete tournament results");
  const pods=new Map();
  for(const {game,winner} of results){
    const e=tournaments[game];if(!e||!["p1","p2"].includes(winner))throw Error("Invalid tournament outcome");
    if(!pods.has(e.pod))pods.set(e.pod,[]);
    const entrants=pods.get(e.pod);
    e.seats.forEach((slot,i)=>{
      const entrant=entrants[slot]??={seat:slot,wins:0,games:0,deck:null},deck=deckSchedule[game][i];
      if(entrant.deck!==null&&entrant.deck!==deck)throw Error("Entrant changed deck");
      entrant.deck=deck;entrant.games++;entrant.wins+=Number(winner===(i?"p2":"p1"));
    });
  }
  return Array.from(pods,([pod,entrants])=>{
    if(entrants.some(e=>e.games!==12)||entrants.reduce((n,e)=>n+e.wins,0)!==entrants.length*6)throw Error("Incomplete pod");
    return {pod,entrants:entrants.sort((a,b)=>b.wins-a.wins||a.seat-b.seat).map(e=>({...e,rank:1+entrants.filter(other=>other.wins>e.wins).length}))};
  }).sort((a,b)=>a.pod-b.pod);
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const pool=buildPool(process.argv.includes("--all-cards"));writeFileSync(process.argv[2],JSON.stringify(pool));console.log(JSON.stringify({decks:pool.decks.length,rejected:pool.rejected.length}));
}
