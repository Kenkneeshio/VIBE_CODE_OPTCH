import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTeamMatch,restoreMatch} from "../team-match.mjs";
import {catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const cards=read("../data/cards.json"),prints=read("../data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const decks=read("../public/buddy-decks.json").map(d=>catalogDeck(readDeck(d.text,cards,prints,ids)));
let matches=0,moves=0;
for(const a of decks)for(const b of decks)for(const c of decks)for(const d of decks){
  const match=createTeamMatch(a,b,c,d,"buddy-check/"+matches);
  let v=match.observe();
  while(!v.winner&&v.revision<1600)v=match.bot();
  assert.match(v.winner,/^Team [AB]$/);
  const s=match.snapshot();assert.deepEqual(restoreMatch(structuredClone(s)).observe(),v);
  for(const p of s.state.players){
    const all=[...p.deck,...p.life,...p.hand,...p.characters,...p.trash,...(p.stage?[p.stage]:[])];
    assert.equal(all.length,50);assert.equal(new Set(all.map(c=>c.instanceId)).size,50);
    const attached=[p.leader,...p.characters].reduce((sum,c)=>sum+c.don,0);
    assert(p.ready>=0&&p.total>=p.ready+attached&&p.total<=10);
  }
  matches++;moves+=v.revision;
}
console.log(JSON.stringify({format:"Buddy Battle",matches,moves,unfinished:0}));
