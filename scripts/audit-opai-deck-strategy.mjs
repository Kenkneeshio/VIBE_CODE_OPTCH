import {readFileSync,writeFileSync} from "node:fs";
import {catalogDeck} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const read=p=>JSON.parse(readFileSync(p));
const cards=read("data/cards.json"),ids=new Set(Object.keys(cards)),prints=read("data/oppp-print-codes.json");
const meta=read("data/opai-card-strategy.json");
const lists=[...read("public/preloaded-decks.json"),...read("public/archive-decks.json")];
const report=lists.map(list=>{
  const d=catalogDeck(readDeck(list.text,cards,prints,ids));
  const members=[d.leader,...Object.keys(d.cards)];
  const relevant=meta.goals.filter(g=>g.leader===d.leader);
  const groups={specialist:[],generic:[],unprofiled:[]};
  for(const id of members){
    const profile=meta.cards[id];
    const specialist=relevant.some(g=>g.leader===id || g.partners.includes(id));
    groups[specialist?"specialist":profile?"generic":"unprofiled"].push(id);
  }
  return {name:list.name,leader:d.leader,...groups,goals:relevant.map(g=>({
    goal:g.id,partners:g.partners,missing:g.partners.filter(id=>!members.includes(id))}))};
});
writeFileSync("data/training/opai-deck-strategy-coverage.json",JSON.stringify(report,null,2)+"\n");
console.log(report.length+" decks",report.filter(row=>!row.goals.length).length+" with no leader-specific goal");
