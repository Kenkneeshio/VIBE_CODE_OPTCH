import {describeDeck} from "./public/general-play.mjs";
import {profileFor} from "./opai-open-hand.mjs";
import { cardClassification } from "./catalog-game.mjs";
import { readFileSync } from "node:fs";
const catalog = JSON.parse(readFileSync(new URL("./data/cards.json", import.meta.url)));
export const preparation = "Before accepting ready, analyze both deck lists and their card text. Search online for matchup strategy and relevant Bandai rulings. Summarize mulligan priorities, DON!! curve, threats, counters and win conditions for your seat. Include source URLs and distinguish inference from rulings.";
function strategies(lobby){
  return Object.fromEntries(Object.entries(lobby.decks).map(([seat,list])=>[seat,describeDeck(list,catalog,profileFor(list,catalog))]));
}
export function lobbyFor(decks) {
  const seats = decks.length === 4 ? ["A1","B1","A2","B2"] : ["p1","p2"];
  return {seats, decks: Object.fromEntries(seats.map((s,i)=>[s,{leader:decks[i].leader,cards:decks[i].cards}])), plans:{}, ready:[], startsAt:null};
}
export function briefing(lobby,seat) {
  if (!lobby?.seats.includes(seat)) throw Error("Choose a seat in this match.");
  const ids = new Set(Object.values(lobby.decks).flatMap(d=>[d.leader,...Object.keys(d.cards)]));
  return {seat,...(lobby.ruleset?{ruleset:lobby.ruleset}:{}),decks:lobby.decks,strategies:strategies(lobby),cards:Object.fromEntries([...ids].map(id=>{
    const {printings, ...card}=catalog[id]; return [id,{...card, classification:cardClassification(id)}];
  })), instructions:preparation+(lobby.ruleset==="buddy"?" This is one four-player Buddy Battle. Seats with the same letter are partners. Consider both opponents and partner defensive responses.":""), plan:lobby.plans[seat] || ""};
}
export function accept(lobby,seat,plan) {
  if (!lobby?.seats.includes(seat)) throw Error("Unknown seat.");
  if (lobby.ready.includes(seat)) return;
  if (typeof plan !== "string" || plan.length > 6000) throw Error("Supply at most 6000 characters of preparation.");
  lobby.plans[seat]=plan;
  lobby.ready.push(seat);
  if(lobby.ready.length===lobby.seats.length) lobby.startsAt=Date.now()+2000;
}
export function waiting(lobby) {
  return lobby && (!lobby.startsAt || Date.now()<lobby.startsAt);
}
export function lobbyView(lobby,revision) {
  const {seats,ready,startsAt,decks}=lobby;
  return {format:seats.length===4?"2v2":"1v1",...(lobby.ruleset?{ruleset:lobby.ruleset}:{}),phase:"preparing",revision,legalActions:[],
    briefingEndpoint:"/api/catalog-match/briefing?seat="+seats[0], instructions:preparation,
    lobby:{seats,ready,startsAt,strategies:strategies(lobby),leaders:Object.fromEntries(seats.map(s=>[s,catalog[decks[s].leader].name]))}};
}
