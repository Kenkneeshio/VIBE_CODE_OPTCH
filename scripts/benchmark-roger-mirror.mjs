import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const [split,count,offset="0",stride="1"]=process.argv.slice(2),n=Number(count),start=Number(offset),step=Number(stride);
if(!["development","final","confirmation","turn-plan","turn-plan-confirmation","resource-plan","tempo","tempo-confirmation","strategy-search","strategy-search-confirm"].includes(split)||!Number.isInteger(n)||n<1||n>500 || !Number.isInteger(start) || !Number.isInteger(step) || start<0 || start>=step)throw Error("Supply development/final and 1–300 seed pairs.");
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const ids=new Set(Object.keys(cards)),parse=d=>catalogDeck(readDeck(d.text,cards,prints,ids));
const deck=parse(read("public/preloaded-decks.json").find(d=>d.leader==="OP13-003"));
const policy=v=>JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261129v6."+v+".json.gz")));
const datedPolicy=minor=>JSON.parse(gunzipSync(readFileSync("data/policies/Opai20261130v6."+minor+".json.gz")));
const frozen=split.startsWith("strategy-search")?datedPolicy(15):null;
const [base,candidate]=frozen?[{...frozen,legalMoveSearch:false},{...frozen,strategySearch:true}]:split.startsWith("tempo")?[7,8].map(datedPolicy):split==="resource-plan"?[6,7].map(datedPolicy):split.startsWith("turn-plan")?[policy(5),datedPolicy(6)]:[4,5].map(policy),games=[];
for(let i=start;!process.env.ROGER_MERGE && i<n;i+=step)for(const seat of ["p1","p2"]){
  const seed="roger64-65/"+split+"/"+i,m=createCatalogMatch(deck,deck,seed,"p1");
  let v=m.observe(),moves=0;
  while(!v.winner && moves<3000){v=m.bot(true,v.activePlayer===seat?candidate:base);moves++;}
  games.push({seed,seat,winner:v.winner,turns:v.turn,moves});
}
if(step>1){writeFileSync(".cache/roger-"+split+"-"+start+".json",JSON.stringify(games));process.exit(0);}
if(process.env.ROGER_MERGE){
  games.length=0;
  for(let k=0;k<Number(process.env.ROGER_MERGE);k++)games.push(...read(".cache/roger-"+split+"-"+k+".json"));
  if(games.length!==2*n || new Set(games.map(g=>g.seed)).size!==n)throw Error("Incomplete shard results");
}
const pairs=[0,0,0],wins=g=>g.winner===g.seat;
for(let i=0;i<games.length;i+=2)pairs[Number(wins(games[i]))+Number(wins(games[i+1]))]++;
const discord=pairs[0]+pairs[2],tail=Math.min(pairs[0],pairs[2]);
let term=2**-discord,p=term;
for(let i=1;i<=tail;i++){term*=((discord-i+1)/i);p+=term;}
const result={candidate:candidate.version,baseline:base.version,split,seedPairs:n,pairs,wins:games.filter(wins).length,
  firstWins:games.filter(g=>g.seat==="p1"&&wins(g)).length,secondWins:games.filter(g=>g.seat==="p2"&&wins(g)).length,
  ...(frozen?{comparison:"Same frozen v6.15. Baseline uses legacy Roger strategy and its original narrow search. Candidate also uses level 5 all-root search with legacy policy rollouts."}:{}),
  stalls:games.filter(g=>!g.winner).length,pairedSignTestTwoSided:Math.min(1,2*p),games};
writeFileSync("data/training/roger-mirror-"+split+".json",JSON.stringify(result)+"\n");
console.log(JSON.stringify({...result,games:games.length}));
