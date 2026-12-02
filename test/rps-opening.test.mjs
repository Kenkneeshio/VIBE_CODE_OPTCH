import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {lobbyFor,submitThrow,openingResult,lobbyView,applyOpeningWinner} from "../match-lobby.mjs";
import {restoreMatch} from "../team-match.mjs";
const presets=JSON.parse(readFileSync(new URL("../public/buddy-decks.json",import.meta.url)));
const decks=presets.map(p=>({leader:p.leader,cards:Object.fromEntries(p.text.trim().split(/\r?\n/).slice(1).map(line=>{
  const [n,id]=line.split("x");return [id,Number(n)];
}))}));
const hands=["rock","paper","scissors"];
function open(lists){
  const lobby=lobbyFor(lists,"rps");lobby.startsAt=1;lobby.ready=[...lobby.seats];lobby.rps.seed="rps-test";
  if(lists.length===4)lobby.ruleset="buddy";
  return lobby;
}
test("all nine throw combinations resolve correctly and first throws stay private",()=>{
  for(const a of hands)for(const b of hands){
    const lobby=open(decks.slice(0,2));
    const throwAs=(seat,hand)=>submitThrow(lobby,{seat,hand,round:1});
    assert.equal(throwAs("p1",a),true);
    const masked=lobbyView(lobby,0).lobby.rps;
    assert.deepEqual(masked.locked,["p1"]);assert.deepEqual(masked.history,[]);
    assert.equal(Object.values(masked).includes(a),false);assert.equal(masked.throws,undefined);
    assert.equal(throwAs("p1",b),false);
    assert.equal(throwAs("p2",b),true);
    const expected=a===b?null:(hands.indexOf(a)-hands.indexOf(b)+3)%3===1?"p1":"p2";
    assert.equal(lobby.rps.winner,expected);
    assert.deepEqual(lobby.rps.history[0],{round:1,throws:{p1:a,p2:b},winner:expected});
    assert.equal(lobby.rps.round,expected?1:2);
    assert.throws(()=>throwAs("p1",a));
  }
});
for(const format of ["duel","buddy"])test(format+" winner receives the native priority and mulligan prompts",()=>{
  const lobby=open(format==="buddy"?decks:decks.slice(0,2)), [one,two]=lobby.rps.captains;
  if(format==="buddy")assert.throws(()=>submitThrow(lobby,{seat:"A2",hand:"rock",round:1}));
  for(const seat of [one,two])submitThrow(lobby,{seat,round:1,hand:"scissors"});
  assert.throws(()=>submitThrow(lobby,{seat:one,hand:[],round:2}));
  submitThrow(lobby,{seat:two,hand:"paper",round:2});
  const resumed=structuredClone(lobby);
  submitThrow(resumed,{seat:one,hand:"rock",round:2});
  assert.equal(openingResult(resumed).opening.winner,two);
  const initial=applyOpeningWinner(resumed,{revision:29,optionsVersion:4});
  const game=restoreMatch(initial), view=game.observe();
  assert.equal(view.revision,29);assert.equal(view.activePlayer,two);
  assert.equal(view.prompt.effectDescription,"PREGAME_FIRST_OR_SECOND");
  game.command(29,{type:"PLAYER_CHOICE",choiceId:"SECOND"});
  const draw=game.observe();assert.equal(draw.prompt.effectDescription,"PREGAME_MULLIGAN");
  assert.equal(draw.activePlayer,one);
  assert.deepEqual(restoreMatch(game.snapshot()).observe(),draw);
});
test("automatic throws lock locally, invalid combinations fail, legacy lobbies use coin",()=>{
  const lobby=open(decks.slice(0,2));
  assert.throws(()=>submitThrow(lobby,{seat:"p1",round:1,hand:"rock",automatic:true}));
  assert.throws(()=>submitThrow({...lobby,startsAt:null},{seat:"p1",round:1,hand:"rock"}));
  assert.equal(submitThrow(lobby,{seat:"p1",round:1,automatic:true}),true);
  assert.ok(hands.includes(lobby.rps.throws.p1));
  assert.equal(lobbyFor(decks.slice(0,2)).rps,undefined);
});
