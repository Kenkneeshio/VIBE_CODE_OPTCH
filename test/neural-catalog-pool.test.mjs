import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {buildPool,schedule,tournamentSchedule,scoreTournaments} from "../scripts/neural-deck-pool.mjs";
import {trainingOpening} from "../scripts/neural-opening.mjs";
import {broadcastFrame} from "../scripts/neural-broadcast.mjs";
import {emptyRanks,recordGameUse,mergeRanks} from "../scripts/neural-rankings.mjs";

test("coverage tournaments span the simulator catalog and replay their sealed opening",()=>{
  const pool=buildPool(true);
  const cards=JSON.parse(readFileSync("data/cards.json","utf8"));
  const coverage=pool.decks.slice(pool.competitiveCount);
  const listed=new Set(coverage.flatMap(d=>[d.leader,...Object.keys(d.cards)]));
  assert.deepEqual(listed,new Set(Object.keys(cards)));
  const visited=new Set();
  for(let offset=0;visited.size<coverage.length && offset<coverage.length*24;offset+=384){
    const event=tournamentSchedule(pool,"coverage-test",offset,384);
    for(let i=0;i<384;i+=24){
      const seats=new Set(event.tables.slice(i,i+24).flat());
      assert.equal(seats.size,4);
      const extra=[...seats].filter(s=>s>=pool.competitiveCount);
      assert.equal(extra.length,2);
      extra.forEach(s=>visited.add(s));
    }
  }
  assert.equal(visited.size,coverage.length);
  const decks=coverage.slice(0,2);
  assert.deepEqual(trainingOpening(decks,"a",0),{method:"coin"});
  const sample=trainingOpening(decks,"sample",1);
  assert.deepEqual(sample,trainingOpening(decks,"sample",1));
  assert.ok(["p1","p2"].includes(sample.winner));
  assert.equal(sample.history.at(-1).winner,sample.winner);
});

test("rank wins by seat and count each used card and same-turn pair once per game",()=>{
  const totals=emptyRanks(),g=recordGameUse();
  for(const code of ["A","A","B","C"])g.action("p1",3,"PLAY_CARD",code);
  g.action("p1",4,"PLAY_CARD","D");g.action("p1",4,"USE_COUNTER","X");
  g.action("p2",3,"USE_COUNTER_EVENT","A");
  g.finish(totals,["L","L"],"p2");
  assert.deepEqual(totals.leaders,{L:[1,2]});assert.deepEqual(totals.cards.A,[1,2]);
  assert.deepEqual(totals.cards.X,[0,1]);assert.deepEqual(totals.combos,{"A|B":[0,1],"A|C":[0,1],"B|C":[0,1]});
  const merged=emptyRanks();mergeRanks(merged,totals);mergeRanks(merged,totals);
  assert.equal(merged.games,2);assert.deepEqual(merged.cards.A,[2,4]);
});

test("a seeded mixed-deck schedule covers all lists before repeats across round boundaries",()=>{
  const book={decks:Array.from({length:11},(_,i)=>({id:String(i)}))};
  const first=schedule(book,"hour",0,3),second=schedule(book,"hour",3,9);
  const seats=[...first,...second].flat();
  assert.deepEqual([...first,...second],schedule(book,"hour",0,12));
  for(const offset of [0,11])assert.equal(new Set(seats.slice(offset,offset+11)).size,11);
  assert.notDeepEqual(first,schedule(book,"different",0,3));
});
test("a viewer frame shows public zones, preserves seat order during defense, and hides private choices",()=>{
  const side=(code,id)=>({leader:{cardNumber:code,instanceId:id,name:id},board:[],hand:[],lifeCount:4,handCount:3,activeDon:2,deckCount:30,trash:[]});
  const a=side("OP13-003","Roger"),b=side("OP18-021","Franky");
  a.hand.push({cardNumber:"SECRET",name:"SECRET",instanceId:"secret"});
  const before={self:a,opponent:b,activePlayer:"p1",turn:2,phase:"MAIN"};
  const after={...before,self:b,opponent:a,activePlayer:"p2"};
  const frame=broadcastFrame(before,after,{type:"DECLARE_ATTACK",attackerInstanceId:"Roger",targetInstanceId:"Franky"});
  assert.equal(frame.text,"Roger attacks Franky");assert.deepEqual(frame.sides.map(s=>s.leader.name),["Roger","Franky"]);
  assert(!JSON.stringify(frame).includes("SECRET"));assert.equal(frame.sides[0].hand,3);
});
test("both adaptive field sizes give each entrant three opponents and three seat-balanced rematches",()=>{
  const book={decks:Array.from({length:99},(_,i)=>({id:String(i)}))};
  for(const field of [4,8,16]){
    const {tables,events}=tournamentSchedule(book,"rotation",0,field*6*4,field);
    const results=events.map((e,game)=>({game,winner:"p1"}));
    const ranking=scoreTournaments({results,tournaments:events,deckSchedule:tables});
    assert.equal(ranking.length,4);
    for(const {pod,entrants} of ranking)for(const e of entrants){
      assert.equal(entrants.length,field);assert.equal(e.games,12);assert.equal(e.wins,6);
      const matches=events.filter(v=>v.pod===pod&&v.seats.includes(e.seat));
      assert.equal(new Set(matches.map(v=>v.seats.find(i=>i!==e.seat))).size,3);
      for(const n of [1,2,3,4])assert.equal(matches.filter(v=>v.meeting===n).length,3);
    }
  }
});
