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
for(const [game,revision,description] of [
  [1,7,"play Scrap while the ramp cost is payable"],
  [1,9,"resolve the rested DON!! on Scrap"],
  [1,20,"develop Oden for ramp plus Blocker"],
  [2,13,"accept Buggy ramp with DON!! already attached"],
  [2,27,"finish Gaban's draw and trash with ramp"],
  [3,23,"accept Yamato's unconditional ramp"],
  [1,34,"save Oden when Bullet's attack already misses"],
  [1,38,"swing with Double Attack before the other attacker"],
  [2,52,"leave the final DON!! active for Scrap"],
  [2,58,"spend Scrap to beat a 9000 attack on a 7000 leader"]
]){
  test("Astra Roger mirror: "+description,()=>{
    const recording=JSON.parse(gunzipSync(readFileSync(directory+"/game-"+game+".json.gz")));
    const match=createCatalogMatch(deck,deck,schedule.games[game-1].seed,schedule.first,schedule.optionsVersion);
    for(const row of recording.actions.slice(0,revision))match.command(row.revision,row.command);
    const expected=recording.actions[revision];
    assert.equal(expected.source,"gpt-6.2-astra");
    assert.equal(match.observe().activePlayer,schedule.games[game-1].astraSeat);
    for(const minor of [6,7]){
      const branch=hydrate(structuredClone(match.snapshot()));
      branch.bot(true,archived(minor),true);
      const chosen=JSON.parse(JSON.stringify(branch.trace.at(-1).command));
      if(minor===6)assert.notDeepEqual(chosen,expected.command);
      else assert.deepEqual(chosen,expected.command);
    }
  });
}
