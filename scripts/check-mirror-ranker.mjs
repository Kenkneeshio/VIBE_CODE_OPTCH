import {readFileSync} from "node:fs";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(p)),cards=load("data/cards.json"),prints=load("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const manifest=process.env.OP_SIM_EVAL_DECKS==="all37"
  ? {decks:[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")]}
  : load(process.env.OP_SIM_EVAL_DECKS || "scripts/astra-mirror-30.json");
const decks=manifest.decks.map(b=>catalogDeck(readDeck(b.text,cards,prints,ids)));
const model=load(process.env.OP_SIM_EVAL_POLICY || ".cache/astra-mirror-30/ranker.json"), results=[];
const baseline=process.env.OP_SIM_BASELINE_POLICY ? load(process.env.OP_SIM_BASELINE_POLICY) : null;
const offset=Number(process.argv[2]||0),stride=Number(process.argv[3]||1),split=process.argv[4]||"development";
for(let i=offset;i<decks.length;i+=stride){
 const d=decks[i], r={leader:d.leader,wins:0,losses:0,stalls:0};
 for(let j=0;j<10;j++)for(const seat of ["p1","p2"]){
  const m=createCatalogMatch(d,!process.env.OP_SIM_MIRRORS_ONLY && j%2?decks[(i+j)%decks.length]:d,"imitation/"+split+"/"+i+"/"+j,"coin");
  let v=m.observe();for(let k=0;!v.winner && k<3000;k++){
   v=m.bot(true,v.activePlayer===seat ? model : baseline);
  }
  if(!v.winner){r.stalls++;if(process.env.OP_SIM_INSPECT_STALL)console.error(JSON.stringify({seed:[split,i,j],seat,turn:v.turn,tail:m.trace.slice(-18),phase:v.phase}));}else r[v.winner===seat?"wins":"losses"]++;
 }
 results.push(r);
}
console.log(JSON.stringify(results));

