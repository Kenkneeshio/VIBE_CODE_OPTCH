import {describeDeck} from "./public/general-play.mjs";
import {profileFor} from "./opai-open-hand.mjs";
import { cardClassification,createCatalogMatch } from "./catalog-game.mjs";
import {createBuddyMatch} from "./buddy-match.mjs";
import { readFileSync } from "node:fs";
import { randomInt } from "node:crypto";
const catalog = JSON.parse(readFileSync(new URL("./data/cards.json", import.meta.url)));
export const preparation = "Before accepting ready, analyze both deck lists and their card text. Search online for matchup strategy and relevant Bandai rulings. Summarize mulligan priorities, DON!! curve, threats, counters and win conditions for your seat. Include source URLs and distinguish inference from rulings.";
function strategies(lobby){
  return Object.fromEntries(Object.entries(lobby.decks).map(([seat,list])=>[seat,describeDeck(list,catalog,profileFor(list,catalog))]));
}
export function lobbyFor(decks, opener = "coin") {
  if(!["coin","rps"].includes(opener))throw Error("Choose coin or rps for the opening method.");
  const seats = decks.length === 4 ? ["A1","B1","A2","B2"] : ["p1","p2"];
  return {seats, decks: Object.fromEntries(seats.map((s,i)=>[s,{leader:decks[i].leader,cards:decks[i].cards}])), plans:{}, ready:[], startsAt:null,
    ...(opener==="rps"?{rps:{captains:seats.slice(0,2),round:1,throws:{},history:[],winner:null}}:{})};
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
  return lobby && (!lobby.startsAt || Date.now()<lobby.startsAt || Boolean(lobby.rps && !lobby.rps.winner));
}
const beats={rock:"scissors",paper:"rock",scissors:"paper"};
export function submitThrow(lobby, {seat, round, hand, automatic=false}) {
  const rps=lobby?.rps;
  if(!rps || rps.winner || !lobby.startsAt || Date.now()<lobby.startsAt)
    throw Error("The rock-paper-scissors round is not open.");
  if(!rps.captains.includes(seat))throw Error("Only the two captains may throw.");
  if(round!==rps.round)throw Error("The throw belongs to an earlier or unknown round.");
  if(typeof automatic!=="boolean" || (automatic ? hand!==undefined : typeof hand!=="string" || !Object.hasOwn(beats,hand)))
    throw Error("Choose rock, paper or scissors, or request an automatic throw.");
  // A seat cannot revise or probe a locked hand, even on the shared-device controller.
  if(Object.hasOwn(rps.throws,seat))return false;
  rps.throws[seat]=automatic ? Object.keys(beats)[randomInt(3)] : hand;
  const [one,two]=rps.captains;
  if(!Object.hasOwn(rps.throws,one) || !Object.hasOwn(rps.throws,two))return true;
  const a=rps.throws[one], b=rps.throws[two];
  rps.winner=a===b?null:beats[a]===b?one:two;
  rps.history.push({round,throws:{...rps.throws},winner:rps.winner});
  rps.throws={};
  if(!rps.winner)rps.round++;
  return true;
}
export function openingResult(lobby) {
  const rps=lobby?.rps;
  return rps?.winner ? {opening:{method:"rps",winner:rps.winner,history:rps.history}} : {};
}
export function applyOpeningWinner(lobby, saved) {
  const lists=lobby.seats.map(seat=>lobby.decks[seat]);
  const winner=lobby.rps.winner, seed=lobby.rps.seed;
  const game=lobby.ruleset==="buddy" ? createBuddyMatch(lists,seed,winner) :
    createCatalogMatch(...lists,seed,"coin",saved.optionsVersion,false,winner);
  const initial=game.snapshot();
  initial.revision=saved.revision;
  return initial;
}
export function lobbyView(lobby,revision) {
  const {seats,ready,startsAt,decks}=lobby;
  return {format:seats.length===4?"2v2":"1v1",...(lobby.ruleset?{ruleset:lobby.ruleset}:{}),phase:"preparing",revision,legalActions:[],
    briefingEndpoint:"/api/catalog-match/briefing?seat="+seats[0], instructions:preparation,
    lobby:{seats,ready,startsAt,strategies:strategies(lobby),leaders:Object.fromEntries(seats.map(s=>[s,catalog[decks[s].leader].name])),
      ...(lobby.rps?{rps:{captains:lobby.rps.captains,round:lobby.rps.round,locked:Object.keys(lobby.rps.throws),
        history:lobby.rps.history,winner:lobby.rps.winner,open:Boolean(startsAt && Date.now()>=startsAt && !lobby.rps.winner)}}:{})}};
}
