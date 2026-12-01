import {readFileSync,writeFileSync} from "node:fs";
import {createCatalogMatch,catalogDeck,leaderColors} from "../catalog-game.mjs";
import {createStoreMatch} from "../team-match.mjs";
import {readDeck} from "../deck-box.mjs";
import {describeDeck} from "../public/general-play.mjs";
import {profileFor} from "../opai-open-hand.mjs";
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json"),ids=new Set(Object.keys(cards));
const parse=list=>catalogDeck(readDeck(list.text,cards,prints,ids));
const lists=[...read("public/preloaded-decks.json"),...read("public/archive-decks.json")],decks=lists.map(parse);
const catalog=[...lists,...read("public/tournament-decks.json")];
const offset=Number(process.argv[2]),jobs=4,duels=[],teams=[],checks={};
function finish(match){
 let v=match.observe(),moves=0;
 while(!v.winner && moves++<3000){
   v=match.bot(true,undefined,true,true,true,true,0);
   for(const c of match.trace.at(-1).strategyChecks??[])checks[c.category]=(checks[c.category]??0)+1;
 }
 if(!v.winner)throw Error("Match stalled");
 return {winner:v.winner,moves};
}
let profiles=0;
for(let i=offset;i<catalog.length;i+=jobs){
 const d=parse(catalog[i]),p=describeDeck(d,cards,profileFor(d,cards));
 if(!p.strengths.length || !p.weaknesses.length)throw Error("Missing deck assessment");
 profiles++;
}
for(let i=offset;i<decks.length;i+=jobs){
 const a=decks[i],b=decks[(i+1)%decks.length];
 duels.push({list:lists[i].name,leader:a.leader,...finish(createCatalogMatch(a,b,"general-v620/"+i))});
 const ally=decks.find((d,j)=>j!==i && leaderColors(d.leader)!==leaderColors(a.leader));
 teams.push({list:lists[i].name,...finish(createStoreMatch(a,a,ally,ally,"general-v620-team/"+i))});
}
writeFileSync(".cache/general-validation-"+offset+".json",JSON.stringify({profiles,duels,teams,checks}));
