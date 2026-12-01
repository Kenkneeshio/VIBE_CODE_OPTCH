import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {createCatalogMatch,catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";

const [candidateFile,proxyFile,output]=process.argv.slice(2);
const read=f=>JSON.parse(readFileSync(f));
const candidate=loadNeuralPolicy(candidateFile),proxy=loadNeuralPolicy(proxyFile);
const dir="data/training/catalog-astra-medium-three",s=read(join(dir,"schedule.json"));
const cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const games=s.games.map((game,i)=>{
  const deck=catalogDeck(readDeck(s.decks[i].text,cards,prints,ids));
  const match=createCatalogMatch(deck,deck,game.seed,s.first,s.optionsVersion,s.identicalOrder);
  const history=gunzipSync(readFileSync(join(dir,"game-"+(i+1)+".jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
  let prefix=true,firstDifference=null,recordedChoices=0,proxyChoices=0,v=match.observe();
  for(let ply=0;!v.winner && ply<2000;ply++){
    const opponent=v.activePlayer===game.astraSeat,old=history[ply];
    if(prefix){assert(old);assert.equal(old.revision,v.revision);assert.equal(old.seat,v.activePlayer);}
    let move;
    if(prefix && opponent){
      move=v.legalActions[old.index];assert.deepEqual(JSON.parse(JSON.stringify(move.command)),old.command);
      if(v.legalActions.length>1)recordedChoices++;
    }else{
      const choice=neuralChoice(match,opponent?proxy.model:candidate.model,v);
      move=v.legalActions.find(a=>a.actionId===choice.actionId);
      if(opponent && v.legalActions.length>1)proxyChoices++;
    }
    if(prefix && JSON.stringify(move.command)!==JSON.stringify(old.command)){
      firstDifference={revision:v.revision,turn:v.turn};prefix=false;
    }
    v=match.act(v.revision,move.actionId);
  }
  assert(v.winner,"Unfinished offline opponent drill");
  return {leader:s.decks[i].name,won:v.winner!==game.astraSeat,turn:v.turn,firstDifference,recordedChoices,proxyChoices};
});
const result={kind:"archived prefix, frozen imitation policy after divergence",candidate:candidate.sha256,
  proxy:proxy.sha256,paidCalls:0,wins:games.filter(g=>g.won).length,games};
writeFileSync(output,JSON.stringify(result,null,2)+"\n");console.log(JSON.stringify(result));
