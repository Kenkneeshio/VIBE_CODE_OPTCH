import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {once} from "node:events";
import {createCatalogMatch,catalogRulesAvailable,catalogRulesVersion} from "../catalog-game.mjs";
import {createBuddyMatch,checkBuddyDeck,supportsBuddyCard,buddyRulesVersion} from "../buddy-match.mjs";
import {eligibleForLeader} from "../deck-box.mjs";
import {historyDimensions,historyEncoder,encodeHistoryDecision,newPublicHistory,rememberPublicAction} from "../history-features.mjs";
import {buildPool} from "./neural-deck-pool.mjs";

const hash=s=>createHash("sha256").update(s).digest("hex");
const cards=JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
const poolCache=new Map();
function addCoverageBuddy(decks) {
  const accepted=new Set(decks.map(d=>d.id));
  const leaders=Object.keys(cards).filter(id=>cards[id].kind==="LEADER"&&supportsBuddyCard(id)).sort();
  for(const leader of leaders) {
    const legal=Object.values(cards).filter(c=>eligibleForLeader(leader,c,cards) && supportsBuddyCard(c.id));
    const order=new Map(legal.map(c=>[c.id,hash(leader+"/"+c.id)]));
    legal.sort((a,b)=>order.get(a.id).localeCompare(order.get(b.id)));
    // Two copies of 25 unique cards give every reachable identity a legal deck.
    for(let i=0;i<legal.length;i+=25) {
      const group=Array.from({length:25},(_,j)=>legal[(i+j)%legal.length].id);
      const list=Object.fromEntries(group.map(c=>[c,2]));
      const id=hash(JSON.stringify([leader,Object.entries(list).sort()]));
      if(accepted.has(id)) continue;
      const deck={id,leader,cards:list,sources:["buddy-coverage/"+leader+"/"+i]};
      checkBuddyDeck(deck);
      accepted.add(id);decks.push(deck);
    }
  }
}
export function trainingPool(format) {
  if(poolCache.has(format))return poolCache.get(format);
  if(format!=="duel"&&format!=="buddy")throw Error("Choose duel or buddy");
  const input=buildPool(format==="duel");
  let decks;
  if(format==="duel")
    decks=input.decks.filter(d=>[d.leader,...Object.keys(d.cards)].every(catalogRulesAvailable));
  else {
    decks=input.decks.filter(d=>{try{checkBuddyDeck(d);return true;}catch{return false;}});
    addCoverageBuddy(decks);
  }
  decks.sort((a,b)=>a.id.localeCompare(b.id));
  const ids=new Set(decks.flatMap(d=>[d.leader,...Object.keys(d.cards)]));
  const includedDecks=new Set(decks.map(d=>d.id));
  const manifest={format,decks,poolHash:hash(decks.map(d=>d.id).join("\n")),cards:ids.size,
    leaders:new Set(decks.map(d=>d.leader)).size,excludedLists:input.rejected.length+
      input.decks.filter(d=>!includedDecks.has(d.id)).length,
    rulesVersion:format==="duel"?catalogRulesVersion:buddyRulesVersion,encoder:historyEncoder,dimensions:historyDimensions};
  poolCache.set(format,manifest);
  return manifest;
}

export function createRolloutService({maxMoves=2400}={}) {
  const games=new Map();
  function take(g,index) {
    if(!Number.isInteger(index) || !g.view.legalActions[index])throw Error("Choice outside the current legal menu");
    const before=g.view,cmd=before.legalActions[index].command;
    const next=g.match.command(before.revision,cmd);
    const accepted=g.match.trace.at(-1);
    rememberPublicAction(g.history,before,cmd,accepted.action);
    g.trace.push({revision:before.revision,seat:before.activePlayer,phase:before.phase,turn:before.turnSequence??before.turn,
      command:cmd,...(accepted.action!==cmd.type?{action:accepted.action}:{}),legal:before.legalActions.length,choice:index});
    g.view=next ?? g.match.observe(false,true);
  }
  function advance(g,result) {
    while(!g.view.winner) {
      if(g.history.length>=maxMoves)throw Error("Exceeded "+maxMoves+" accepted actions");
      if(!g.view.legalActions.length)throw Error(g.view.rulesHold??"Empty legal menu in "+g.view.phase);
      if(g.view.legalActions.length!==1)break;
      take(g,0);
    }
    if(g.view.winner) {
      const winner=g.view.winner.replace(/^Team /,"");
      result.done.push({id:g.id,seed:g.seed,format:g.format,deckIndices:g.deckIndices,first:g.first??null,
        firstPlayer:g.view.firstPlayer,winner,moves:g.history.length,turn:g.view.turnSequence??g.view.turn,
        trace:g.trace,rulesVersion:g.view.rulesVersion,encoder:historyEncoder,poolHash:g.poolHash});
      games.delete(g.id);
      return;
    }
    const v=g.view;
    result.views.push({id:g.id,seat:v.activePlayer,revision:v.revision,turn:v.turnSequence??v.turn,phase:v.phase,
      actions:v.legalActions.length,...encodeHistoryDecision(v,g.history)});
  }
  function handle(req) {
    if(req.op==="pool")return trainingPool(req.format);
    if(req.op==="drop") {
      let dropped=0;
      for(const id of req.ids)if(games.delete(id))dropped++;
      return {dropped};
    }
    if(req.op!=="start"&&req.op!=="step")throw Error("Unknown worker request");
    const result={views:[],done:[],failed:[]},pool=req.op==="start"?trainingPool(req.format):null;
    const seen=new Set();
    for(const item of req.op==="start"?req.games:req.choices) {
      const id=item.id;
      if(seen.has(id))throw Error("Duplicate game ID in batch");
      seen.add(id);
      if(req.op==="start" && games.has(id)) {
        result.failed.push({id,reason:"Game already active"});
        continue;
      }
      try{
        let g;
        if(req.op==="start") {
          const {format}=req,{seed,deckIndices,first}=item,n=format==="duel"?2:4;
          if(typeof seed!=="string"||!seed||!Array.isArray(deckIndices)||deckIndices.length!==n||
            !deckIndices.every(i=>Number.isInteger(i)&&pool.decks[i]))throw Error("Invalid seed or deck indices");
          const seats=deckIndices.map(i=>pool.decks[i]);
          const match=format==="duel"?createCatalogMatch(...seats,seed,"coin",4,false,first):
            createBuddyMatch(seats,seed,first);
          g={id,seed,format,deckIndices,first,match,view:match.observe(false,true),poolHash:pool.poolHash,
            history:newPublicHistory(),trace:[]};
          games.set(id,g);
        }else{
          g=games.get(id);
          if(!g)throw Error("No active game for this choice");
          if(item.revision!==undefined && item.revision!==g.view.revision)throw Error("Stale revision");
          take(g,item.index);
        }
        advance(g,result);
      }catch(e){
        const g=games.get(id);
        result.failed.push({id,reason:e.message,seed:g?.seed??item.seed,deckIndices:g?.deckIndices??item.deckIndices,
          revision:g?.view.revision,phase:g?.view.phase,trace:g?.trace});
        games.delete(id);
      }
    }
    return result;
  }
  return {handle};
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const service=createRolloutService();
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    let result;
    try{result=service.handle(JSON.parse(line));}
    catch(e){result={error:e.message};}
    if(!process.stdout.write(JSON.stringify(result)+"\n"))await once(process.stdout,"drain");
  }
}
