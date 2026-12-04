import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {once} from "node:events";
import {gunzipSync} from "node:zlib";
import {createCatalogMatch,catalogRulesAvailable,catalogRulesVersion} from "../catalog-game.mjs";
import {createBuddyMatch,checkBuddyDeck,supportsBuddyCard,buddyRulesVersion} from "../buddy-match.mjs";
import {copyLimit,eligibleForLeader} from "../deck-box.mjs";
import {historyDimensions,historyEncoder,encodeHistoryDecision,newPublicHistory,rememberPublicAction,publicHistoryState} from "../history-features.mjs";
import {buildPool} from "./neural-deck-pool.mjs";

const hash=s=>createHash("sha256").update(s).digest("hex");
const cards=JSON.parse(readFileSync(new URL("../data/cards.json",import.meta.url)));
const poolCache=new Map();
const rulesFor=format=>format==="duel"?catalogRulesVersion:buddyRulesVersion;
const sortedCards=list=>Object.fromEntries(Object.entries(list).sort(([a],[b])=>a<b?-1:a>b?1:0));
const identity=d=>hash(JSON.stringify([d.leader,Object.entries(d.cards).sort()]));
const canonicalDeckOrder="card-id-ascending-v1", legacyDeckOrder="recorded-object-order-v0";
const orderHash=decks=>hash(JSON.stringify(decks.map(d=>[d.id,Object.keys(d.cards)])));
export function readFrozenPool(path,format) {
  const pool=JSON.parse(gunzipSync(readFileSync(path)));
  if(pool.format!==format || pool.rulesVersion!==rulesFor(format) || pool.encoder!==historyEncoder)
    throw Error("Frozen pool rules, format or encoder differ for "+format);
  if(!Array.isArray(pool.decks)||!pool.decks.length)throw Error("Empty frozen deck pool");
  const decks=new Set();
  const order=pool.deckOrderVersion??legacyDeckOrder;
  if(![legacyDeckOrder,canonicalDeckOrder].includes(order))throw Error("Unknown deck-order version");
  for(const d of pool.decks) {
    if(!Object.hasOwn(cards,d.leader)||cards[d.leader].kind!=="LEADER"||identity(d)!==d.id||decks.has(d.id))
      throw Error("Frozen pool contains a duplicate or altered deck "+d.id);
    if(format==="buddy")checkBuddyDeck(d);
    else {
      const main=Object.entries(d.cards);
      if(!catalogRulesAvailable(d.leader) || main.some(([id,n])=>!catalogRulesAvailable(id)||
        !eligibleForLeader(d.leader,cards[id],cards)||!Number.isInteger(n)||n<1||n>copyLimit(cards[id])) ||
        main.reduce((count,[,n])=>count+n,0)!==50)throw Error("Frozen pool contains an ineligible deck "+d.id);
    }
    decks.add(d.id);
    if(order===canonicalDeckOrder)d.cards=sortedCards(d.cards);
  }
  if(hash(pool.decks.map(d=>d.id).join("\n"))!==pool.poolHash)throw Error("Frozen pool fingerprint mismatch");
  const fingerprint=orderHash(pool.decks);
  if((order===canonicalDeckOrder || pool.deckOrderHash!==undefined) && pool.deckOrderHash!==fingerprint)
    throw Error("Frozen deck-order fingerprint mismatch");
  pool.deckOrderVersion=order;
  pool.deckOrderHash=fingerprint;
  return pool;
}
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
  if(format!=="duel"&&format!=="buddy")throw Error("Choose duel or buddy");
  const frozen=process.env.OPAI_HISTORY_POOL_DIR && resolve(process.env.OPAI_HISTORY_POOL_DIR,format+"-pool.json.gz");
  const key=frozen??format;
  if(poolCache.has(key))return poolCache.get(key);
  if(frozen&&existsSync(frozen)) {
    const pool=readFrozenPool(frozen,format);
    poolCache.set(key,pool);
    return pool;
  }
  const input=buildPool(format==="duel");
  let decks;
  if(format==="duel")
    decks=input.decks.filter(d=>[d.leader,...Object.keys(d.cards)].every(catalogRulesAvailable));
  else {
    decks=input.decks.filter(d=>{try{checkBuddyDeck(d);return true;}catch{return false;}});
    addCoverageBuddy(decks);
  }
  decks.sort((a,b)=>a.id.localeCompare(b.id));
  // The rules engine creates physical instances in the incoming card order. Canonical
  // order makes a deal reproducible even when a JSON writer sorts dictionary keys.
  for (const d of decks)d.cards=sortedCards(d.cards);
  const ids=new Set(decks.flatMap(d=>[d.leader,...Object.keys(d.cards)]));
  const includedDecks=new Set(decks.map(d=>d.id));
  const manifest={format,decks,poolHash:hash(decks.map(d=>d.id).join("\n")),cards:ids.size,
    deckOrderVersion:canonicalDeckOrder,deckOrderHash:orderHash(decks),
    leaders:new Set(decks.map(d=>d.leader)).size,excludedLists:input.rejected.length+
      input.decks.filter(d=>!includedDecks.has(d.id)).length,
    rulesVersion:rulesFor(format),encoder:historyEncoder,dimensions:historyDimensions};
  poolCache.set(key,manifest);
  return manifest;
}

// Version 0 used all rules-legal actions. Version 1 reuses the game's public
// policy menu, which removes Smoker's redundant DON!! activation after the
// Character reactivation prohibition has already taken effect this turn.
// Version 2 recognizes both equivalent schemas of the entire costless ability.
export function historyPolicyView(match,raw,version=0) {
  if(version===0)return raw;
  if((version===1||version===2) && raw.format==="1v1")return match.policyView(raw,version);
  throw Error("Unsupported history policy menu version "+version);
}

export function createRolloutService({maxMoves,maxBuddyMovesPerTurn=512,wire=process.env.OPAI_HISTORY_WIRE}={}) {
  const games=new Map();
  function take(g,index) {
    if(!Number.isInteger(index) || !g.menu.legalActions[index])throw Error("Choice outside the current legal menu");
    const before=g.view,action=g.menu.legalActions[index],cmd=action.command;
    const rawIndex=g.menu===before?index:before.legalActions.indexOf(action);
    if(rawIndex<0)throw Error("Scored choice missing from original legal menu");
    const next=g.match.command(before.revision,cmd);
    const accepted=g.match.trace.at(-1);
    rememberPublicAction(g.history,before,cmd,accepted.action,g.publicState);
    g.publicState=undefined;
    g.trace.push({revision:before.revision,seat:before.activePlayer,phase:before.phase,turn:before.turnSequence??before.turn,
      command:cmd,...(accepted.action!==cmd.type?{action:accepted.action}:{}),legal:before.legalActions.length,choice:rawIndex,
      ...(g.menu!==before?{policyMenu:{choice:index,legal:g.menu.legalActions.length}}:{})});
    g.view=next ?? g.match.observe(false,true);
    if(g.view.turn!==before.turn)g.turnStartMove=g.history.length;
  }
  function advance(g,result) {
    while(!g.view.winner) {
      const absolute=maxMoves??(g.format==="buddy"?20000:2400);
      if(g.history.length>=absolute)throw Error("Exceeded "+absolute+" accepted actions");
      if(g.format==="buddy" && g.history.length-g.turnStartMove>=maxBuddyMovesPerTurn)
        throw Error("No Buddy turn handoff in "+maxBuddyMovesPerTurn+" accepted actions");
      g.menu=historyPolicyView(g.match,g.view,g.policyMenuVersion);
      if(!g.menu.legalActions.length)throw Error(g.view.rulesHold??"Empty legal menu in "+g.view.phase);
      if(g.menu.legalActions.length!==1)break;
      take(g,0);
    }
    if(g.view.winner) {
      const winner=g.view.winner.replace(/^Team /,"");
      result.done.push({id:g.id,seed:g.seed,format:g.format,deckIndices:g.deckIndices,first:g.first??null,
        firstPlayer:g.view.firstPlayer,winner,moves:g.history.length,turn:g.view.turnSequence??g.view.turn,
        trace:g.trace,rulesVersion:g.view.rulesVersion,encoder:historyEncoder,poolHash:g.poolHash,
        deckOrderVersion:g.deckOrderVersion,deckOrderHash:g.deckOrderHash,
        ...(g.policyMenuVersion?{policyMenuVersion:g.policyMenuVersion}:{})});
      games.delete(g.id);
      return;
    }
    const v=g.menu;
    // Menu filtering only changes the action list. Reuse this player's visible
    // card index when the accepted action is appended to public history.
    g.publicState=publicHistoryState(v);
    result.views.push({id:g.id,seat:v.activePlayer,revision:v.revision,turn:v.turnSequence??v.turn,phase:v.phase,
      actions:v.legalActions.length,...encodeHistoryDecision(v,g.history,wire || true,g.publicState)});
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
            // Supervisors predating version negotiation omit this field. A
            // worker recycled by such a supervisor must use its other workers'
            // original menu until the whole lane crosses a release boundary.
            policyMenuVersion:req.policyMenuVersion??0,
            deckOrderVersion:pool.deckOrderVersion,deckOrderHash:pool.deckOrderHash,
            history:newPublicHistory(),trace:[],turnStartMove:0};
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
          revision:g?.view.revision,phase:g?.view.phase,turn:g?.view.turnSequence??g?.view.turn,
          rulesVersion:g?.view.rulesVersion,poolHash:g?.poolHash,deckOrderHash:g?.deckOrderHash,
          ...(g?.policyMenuVersion?{policyMenuVersion:g.policyMenuVersion}:{}),turnStartMove:g?.turnStartMove,trace:g?.trace});
        games.delete(id);
      }
    }
    return result;
  }
  return {handle};
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const framed=process.env.OPAI_HISTORY_FRAME==="1";
  const service=createRolloutService(framed?{wire:"binary"}:{});
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    let result;
    try{result=service.handle(JSON.parse(line));}
    catch(e){result={error:e.message};}
    let reply;
    if(framed) {
      const blocks=[];
      for(const view of result.views??[]) {
        blocks.push(view.rawFeatures);
        delete view.rawFeatures;
      }
      const metadata=Buffer.from(JSON.stringify(result));
      const prefix=Buffer.allocUnsafe(9);
      prefix[0]=0x1e;
      prefix.writeUInt32LE(metadata.length,1);
      const size=blocks.reduce((total,b)=>total+b.length,0);
      prefix.writeUInt32LE(size,5);
      reply=Buffer.concat([prefix,metadata,...blocks],prefix.length+metadata.length+size);
    } else reply=JSON.stringify(result)+"\n";
    if(!process.stdout.write(reply))await once(process.stdout,"drain");
  }
}
