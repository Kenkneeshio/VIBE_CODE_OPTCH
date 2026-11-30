import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {createCatalogMatch,catalogDeck,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {judgeContinuation} from "../opai-strength-rubric.mjs";
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),frozen=v=>JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261130v6."+v+".json.gz")));
const deck=catalogDeck(readDeck(read("data/training/roger-adaptive-01/schedule.json").decks[0].text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
const judge=frozen(8),base={...frozen(15),legalMoveSearch:false},combined={...base,legalMoveSearch:true,strategySearch:true},results=[];
const k=Number(process.argv[2]);
for(let n=k;n<40;n+=4){
  const seed="unseen-roger-strength-v1/"+n,game=createCatalogMatch(deck,deck,seed,"p1",3,true),examples=new Map();
  let v=game.observe(),steps=0;
  while(!v.winner && steps++<1000){
    if(v.legalActions.length>1){
      const phase=v.turn<=2?"opening":v.turn<=4?"development":"closing";
      const identity=phase+"/"+v.activePlayer,priority=createHash("sha256").update(seed+"/"+v.revision).digest("hex");
      if(!examples.has(identity) || examples.get(identity).priority>priority)
        examples.set(identity,{priority,snapshot:structuredClone(game.snapshot()),phase});
    }
    v=game.bot(true,judge,false,true,true,true,0);
  }
  for(const {snapshot,phase} of examples.values()){
    const choices=[];
    for(const policy of [base,combined]){
      const branch=hydrate(structuredClone(snapshot)),actor=branch.observe().activePlayer==="p1"?0:1;
      branch.bot(true,policy,true);
      const cmd=branch.trace.at(-1).command;
      choices.push({cmd,...judgeContinuation(branch,actor,cards,judge)});
    }
    results.push({seed,phase,revision:snapshot.revision,changed:JSON.stringify(choices[0].cmd)!==JSON.stringify(choices[1].cmd),base:choices[0].value,combined:choices[1].value});
  }
}
writeFileSync(".cache/strength-heldout-"+k+".json",JSON.stringify(results));
