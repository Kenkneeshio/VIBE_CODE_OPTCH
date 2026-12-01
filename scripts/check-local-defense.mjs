import {readFileSync} from "node:fs";
import {catalogDeck,createCatalogMatch,leaderColors} from "../catalog-game.mjs";
import {createStoreMatch} from "../team-match.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(p)),cards=load("data/cards.json"),ids=new Set(Object.keys(cards)),prints=load("data/oppp-print-codes.json");
const lists=[...load("public/preloaded-decks.json"),...load("public/archive-decks.json")];
const decks=lists.map(b=>catalogDeck(readDeck(b.text,cards,prints,ids)));
const index=Number(process.argv[2]||0),stride=Number(process.argv[3]||1);
const scores={duel:[0,0],team:[0,0]};
for(let i=index;i<decks.length;i+=stride) for(const team of [false,true]){
  for(let r=0;r<(team?1:4);r++){
    const a=decks[i],b=decks[(i+1+r*7)%decks.length];
    const partners=Array.from({length:decks.length},(_,j)=>decks[(i+j+5)%decks.length]);
    const c=partners.find(x=>x!==b&&leaderColors(x.leader)!==leaderColors(a.leader));
    const d=partners.find(x=>x!==a&&x!==c&&leaderColors(x.leader)!==leaderColors(b.leader));
    for(const side of [0,1]){
      const seed="defense-holdout-1/"+i+"/"+r;
      const match=team?createStoreMatch(a,b,c,d,seed,i%2+1,true):createCatalogMatch(a,b,seed,"coin");
      let v=match.observe();
      for(let n=0;!v.winner && n<(team?2400:1200);n++){
        const isRight=team?v.activePlayer.startsWith("B"):v.activePlayer==="p2";
        v=match.bot(Number(isRight)===side);
      }
      if(!v.winner)throw Error("Stalled "+seed);
      const winner=team?(side?"Team B":"Team A"):(side?"p2":"p1");
      scores[team?"team":"duel"][v.winner===winner?0:1]++;
    }
  }
}
console.log(JSON.stringify(scores));
