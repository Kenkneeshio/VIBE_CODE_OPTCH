import {searchBudget} from "./opai-search.mjs";
import {observedPosition} from "./astra-observer.mjs";
import {lobbyFor,briefing} from "./match-lobby.mjs";
import {prepareCodex,chooseCodexMove,observeCodexMove} from "./codex-opponent.mjs";
import {readFileSync,readdirSync} from "node:fs";
import {catalogDeck,createCatalogMatch,localAIVersion} from "./catalog-game.mjs";
import {createTeamMatch,createStoreMatch} from "./team-match.mjs";
import {buddyVersion} from "./buddy-match.mjs";
import {readDeck} from "./deck-box.mjs";
import {savedPolicy} from "./opai-policy-archive.mjs";
const load=p=>JSON.parse(readFileSync(new URL(p,import.meta.url)));
const cards=load("./data/cards.json"),prints=load("./data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const current=load("./data/local-action-policy.json");
export const engineVersions=[...new Set([localAIVersion,...readdirSync(new URL("./data/policies/",import.meta.url))
  .map(f=>f.replace(/\.json\.gz$/,"")).filter(v=>/^Opai\d{8}v\d+\.\d+$/.test(v))])];
export const modelId="gpt-6.2-astra";
export function batchConfig(input,allowModel=Boolean(process.env.GAME_CODEX_BIN)){
  if(!input || !["1v1","2v2"].includes(input.format))throw Error("Choose 1v1 or 2v2.");
  if(!Number.isInteger(input.rounds)||input.rounds<1||input.rounds>100)throw Error("Choose 1 to 100 rounds.");
  if(typeof input.seed!=="string" || !input.seed.trim() || input.seed.length>100)throw Error("Supply a seed of 1 to 100 characters.");
  if(!["coin","alternate","p1","p2"].includes(input.first) || (input.format==="2v2" && input.first!=="coin"))throw Error("Invalid first-player setting.");
  if(!Array.isArray(input.seats)||input.seats.length!==(input.format==="1v1"?2:4))throw Error("Choose a deck and engine for each seat.");
  if(input.ruleset!==undefined && (input.format!=="2v2"||!["store","buddy"].includes(input.ruleset)))throw Error("Unknown team ruleset.");
  const buddy=input.format==="2v2" && input.ruleset!=="store";
  const seats=input.seats.map((s,i)=>{
    if(!s || !((buddy?s.version===buddyVersion:engineVersions.includes(s.version)) || (allowModel && s.version===modelId)))throw Error("Unknown engine at seat "+(i+1));
    if(s.observer && (s.version===modelId || s.observer!==modelId))throw Error("Choose a local OPAI engine for observation.");
    if(s.searchDifficulty!==undefined)searchBudget(s.searchDifficulty);
    const deck=catalogDeck(readDeck(s.text,cards,prints,ids));
    return {name:String(s.name||deck.leader).slice(0,200),text:s.text,version:s.version,...(s.searchDifficulty===undefined||buddy?{}:{searchDifficulty:s.searchDifficulty}),...(s.observer?{observer:modelId}:{}),openHand:!buddy && s.version!==modelId && s.openHand!==false,deckOrder:!buddy && s.version!==modelId && s.deckOrder!==false,knownLife:!buddy && s.version!==modelId && s.knownLife!==false,deck};
  });
  if(input.format==="2v2")(buddy?createTeamMatch:createStoreMatch)(...seats.map(s=>s.deck),"validate-batch",1,true);
  if(input.identicalOrder && (input.format!=="1v1" || seats[0].deck.leader!==seats[1].deck.leader ||
     JSON.stringify(Object.entries(seats[0].deck.cards).sort())!==JSON.stringify(Object.entries(seats[1].deck.cards).sort())))
    throw Error("Identical order requires two matching 1v1 decks.");
  return {...(input.identicalOrder?{identicalOrder:true}:{}),...(input.format==="2v2"?{ruleset:buddy?"buddy":"store"}:{}),format:input.format,seed:input.seed.trim(),rounds:input.rounds,first:input.first,seats};
}
export async function runRound(config,round,record,{prepare=prepareCodex,choose=chooseCodexMove,observe=observeCodexMove,stopped=()=>false}={}){
  const {format,seats}=config,team=format==="2v2",seed=config.seed+"/"+(config.identicalOrder && config.first==="alternate"?Math.ceil(round/2):round);
  const buddy=team&&config.ruleset==="buddy";
  const rankers=seats.map(s=>s.version===modelId||buddy?null:savedPolicy(s.version,current));
  const labels=team?["A1","B1","A2","B2"]:["p1","p2"];
  const first=config.first==="alternate"?(round%2?"p1":"p2"):config.first;
  const match=team?(buddy?createTeamMatch:createStoreMatch)(...seats.map(s=>s.deck),seed,round,true):
    createCatalogMatch(seats[0].deck,seats[1].deck,seed,first,undefined,config.identicalOrder===true);
  const lobby=lobbyFor(seats.map(s=>s.deck));
  if(team)lobby.ruleset=buddy?"buddy":"store";
  for(const [i,s] of seats.entries()){
    if(stopped())throw Error("Batch stopped.");
    if(s.version===modelId)lobby.plans[labels[i]]=await prepare(modelId,briefing(lobby,labels[i]));
  }
  const started={},last=new Map();
  let view=match.observe(),moves=0;
  const strategyTotals={};
  while(!view.winner){
    if(moves>=(team?6000:3000))throw Error("Decision limit reached at round "+round+", revision "+view.revision);
    const table=view.activeTable??1,actor=view.activePlayer,index=labels.indexOf(actor);
    if(index<0)throw Error("Unknown active seat "+actor);
    if(!started[table] && view.phase==="MAIN")started[table]=view.turnPlayer;
    if(moves%16===0)await new Promise(resolve=>setImmediate(resolve));
    if(stopped())throw Error("Batch stopped.");
    let decision,next;
    if(seats[index].version===modelId){
      decision=await choose(modelId,view,briefing(lobby,actor));
      match.act(view.revision,decision.actionId);next=match.observe();
    }else next=match.bot(true,rankers[index],true,seats[index].openHand,seats[index].deckOrder,seats[index].knownLife,seats[index].searchDifficulty);
    const state=team&&!buddy?match.snapshot().tables[table-1]:match.snapshot();
    const entry=state.trace.at(-1);
    const action=view.legalActions.find(a=>JSON.stringify(a.command)===JSON.stringify(entry.command));
    const observerNote=seats[index].observer && view.legalActions.length>1 ? await observe(observedPosition(view,entry.command,entry.shortTerm)) : undefined;
    const board=state.state.players.map(p=>({life:p.life.length,hand:p.hand.length,characters:p.characters.filter(Boolean).length,deck:p.deck.length}));
    for(const check of entry.strategyChecks??[]){
      const totals=strategyTotals[actor]??={};
      const item=totals[check.category]??={met:0,opportunities:0};
      item.opportunities++;if(check.met)item.met++;
    }
    record({round,seed,table,revision:view.revision,turn:view.turn,phase:view.phase,actor,version:seats[index].version,
      deck:seats[index].name,openHand:seats[index].openHand,deckOrder:seats[index].deckOrder,knownLife:seats[index].knownLife,options:view.legalActions.length,summary:action?.summary??entry.action,
      ...(observerNote?{observerNote}:{}),searchDifficulty:entry.searchDifficulty,search:entry.search,strategyChecks:entry.strategyChecks,command:entry.command,reason:decision?.reason??entry.reason,shortTerm:decision?.shortTerm??entry.shortTerm,longTerm:decision?.longTerm??entry.longTerm,goal:entry.goalId,board});
    last.set(table,{table,first:started[table],turns:state.state.turn.number,board,winner:buddy?next.winner:state.state.winner==null?null:labels[(table-1)*2+state.state.winner]});
    view=next;moves++;
  }
  return {round,seed,winner:view.winner,moves,strategyTotals,tables:[...last.values()].sort((a,b)=>a.table-b.table),score:view.score};
}
