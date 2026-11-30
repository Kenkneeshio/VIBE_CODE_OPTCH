import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import test from "node:test";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const directory="data/training/roger-astra-three";
const read=path=>JSON.parse(readFileSync(path));
const schedule=read(directory+"/schedule.json"),cards=read("data/cards.json");
const deck=catalogDeck(readDeck(schedule.decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const archived=minor=>JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261130v6."+minor+".json.gz")));
// Each revision is an independent recorded Astra decision. Replay the actual
// prefix before comparing policies, including exact attack targets and costs.
const cases=[
  [1,0,false,"Keep hand - Scrap ramps into Oden, and both Utas provide +2000 counter until Newgate makes them cost 2"],
  [1,2,true,"End turn - Roger has no attached DON!!, so Scrap cannot ramp"],
  [1,8,true,"Activate effect"],
  [1,13,false,"End turn - Divine Departure needs 5 active DON!! for its Main effect"],
  [1,16,true,"Pass - At five life, taking the 6000 hit adds a card to hand and preserves both Uta counters"],
  [1,21,true,"1 - Roger has an attached DON!!, so Oden can add one rested DON!! at no hand cost"],
  [1,26,false,"End turn - No active DON!! remain to pay Divine Departure's 5-DON!! Main effect"],
  [1,29,false,"Counter with Uta"],
  [1,37,true,"Play Edward.Newgate"],
  [1,41,false,"Kouzuki Oden attacks Douglas Bullet"],
  [1,44,false,"End turn - Divine Departure's Main effect requires resting 5 DON!!, and none are active"],
  [1,47,true,"Counter with Douglas Bullet"],
  [1,54,true,"Play Gol.D.Roger"],
  [1,65,false,"End turn - No attack is available"],
  [1,93,true,"Gol.D.Roger attacks Gol.D.Roger"],
  [2,4,true,"Play Shanks"],
  [2,5,true,"Keep OP13-071"],
  [2,12,true,"Play Buggy"],
  [2,20,true,"Pass - The 6000 attack hits the 5000 leader for one life, leaving three life with no opposing characters on board"],
  [2,25,true,"Play Scopper Gaban"],
  [2,26,true,"Choose P-107"],
  [2,34,false,"Counter with Nekomamushi"],
  [2,42,false,"Counter with Shanks"],
  [2,45,true,"Play Edward.Newgate"],
  [2,49,false,"Scopper Gaban attacks Douglas Bullet"],
  [2,64,false,"Play Roronoa Zoro"],
  [2,65,false,"Activate Roronoa Zoro"],
  [2,66,false,"Roronoa Zoro attacks Roronoa Zoro"],
  [2,80,false,"End turn - Shanks and Buggy each have 2000 power with no active DON!!, so neither can hit the 7000-power leader or the 9000-power Zoro"],
  [2,89,false,"Counter with Scopper Gaban"],
  [2,110,true,"Gol.D.Roger attacks Gol.D.Roger"],
  [3,0,false,"Keep hand - Scrap bridges into Oden, whose ramp puts Zoro and Newgate within reach"],
  [3,22,true,"Play Yamato"],
  [3,32,false,"Pass - The 6000 attack targets Roger at four life, and the opponent still has five active DON!! to power another attack"],
  [3,41,true,"Play Shanks"],
  [3,42,true,"Keep OP13-071"],
  [3,47,false,"Block with Yamato"],
  [3,50,true,"Play Roronoa Zoro"],
  [3,54,true,"Attach DON!! to Edward.Newgate"],
  [3,60,false,"End turn - The opposing Characters are all active, so Rush: Character offers no target"],
  [3,64,false,"Counter with Scopper Gaban"],
  [3,68,false,"Counter with Scopper Gaban"],
  [3,76,false,"Activate Roronoa Zoro"],
  [3,81,false,"Roronoa Zoro attacks Roronoa Zoro"],
  [3,90,false,"Gol.D.Roger attacks Gol.D.Roger"],
  [3,96,false,"End turn - Buggy and Shanks each have 2000 power against two 9000-power targets"],
  [3,99,false,"Counter with Scopper Gaban"],
  [3,106,true,"Counter with Kouzuki Oden"],
  [3,111,false,"Counter with Nekomamushi"],
  [3,112,true,"Counter with Nekomamushi"],
 ];
assert.equal(new Set(cases.map(([game,revision])=>game+"/"+revision)).size,50);
const baseline=archived(7),candidate=archived(8);
for(const [game,revision,previouslyMatched,title] of cases){
  test("Roger game "+game+" move "+revision+" - "+title,()=>{
    const recording=JSON.parse(gunzipSync(readFileSync(directory+"/game-"+game+".json.gz")));
    const match=createCatalogMatch(deck,deck,schedule.games[game-1].seed,schedule.first,schedule.optionsVersion);
    for(const row of recording.actions.slice(0,revision))match.command(row.revision,row.command);
    const expected=recording.actions[revision];
    assert.equal(expected.source,"gpt-6.2-astra");
    assert.equal(match.observe().activePlayer,schedule.games[game-1].astraSeat);
    assert.ok(match.observe().legalActions.length>1);
    for(const policy of [baseline,candidate]){
      const branch=hydrate(structuredClone(match.snapshot()));
      branch.bot(true,policy,true);
      const command=JSON.parse(JSON.stringify(branch.trace.at(-1).command));
      if(policy===baseline && !previouslyMatched)assert.notDeepEqual(command,expected.command);
      else assert.deepEqual(command,expected.command);
    }
  });
}
