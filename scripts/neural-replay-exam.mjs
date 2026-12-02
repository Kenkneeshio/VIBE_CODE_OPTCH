import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {createCatalogMatch,catalogDeck,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {loadNeuralPolicy,neuralScores,neuralChoice} from "../neural-controller.mjs";

const [folder,checkpoint,output,auditName="capture.json.audit"]=process.argv.slice(2),read=p=>JSON.parse(readFileSync(p));
const {model,sha256}=loadNeuralPolicy(checkpoint),audit=read(join(folder,auditName));
assert.equal(audit.encoderVersion,model.encoderVersion);
const groups=new Map();
const attackTargeting={windows:0,teacherLeader:0,modelLeader:0,teacherCharacter:0,modelCharacter:0};
for(const r of audit.rows){
  const scores=neuralScores(model,r.features),max=Math.max(...scores);
  const top=scores.indexOf(max);
  if(r.leaderAttacks?.length && r.characterAttacks?.length){
    attackTargeting.windows++;
    attackTargeting.teacherLeader+=Number(r.leaderAttacks.includes(r.choice));
    attackTargeting.modelLeader+=Number(r.leaderAttacks.includes(top));
    attackTargeting.teacherCharacter+=Number(r.characterAttacks.includes(r.choice));
    attackTargeting.modelCharacter+=Number(r.characterAttacks.includes(top));
  }
  const game=r.archive??r.group;
  const stats=groups.get(game)??{correct:0,count:0,logLoss:0};
  stats.correct+=Number(top===r.choice);stats.count++;
  stats.logLoss+=max+Math.log(scores.reduce((sum,v)=>sum+Math.exp(v-max),0))-scores[r.choice];
  groups.set(game,stats);
}
const summaries=[...groups.values()];
const dir="data/training/catalog-astra-medium-three",schedule=read(join(dir,"schedule.json"));
const results=read(join(dir,"results.json")),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const drills=auditName!=="capture.json.audit"?[]:results.games.map((g,i)=>{
  const deck=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,new Set(Object.keys(cards))));
  const match=createCatalogMatch(deck,deck,g.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  const moves=gunzipSync(readFileSync(join(dir,"game-"+(i+1)+".jsonl.gz"))).toString().trim().split("\n").map(JSON.parse);
  for(const row of moves.slice(0,g.lastAttack.revision))match.command(row.revision,row.command);
  const v=match.observe(),seat=v.activePlayer,chosen=neuralChoice(match,model,v);
  const action=v.legalActions.find(a=>a.actionId===chosen.actionId);
  assert.equal(seat,g.astraSeat);
  let nodes=0;
  function finishes(branch,depth){
    const b=branch.observe();
    if(b.winner)return b.winner===seat?"win":"survives";
    if(!branch.snapshot().state.turn.battle)return "survives";
    if(depth>=20 || ++nodes>2000)return "unresolved";
    const legal=b.activePlayer===seat?[b.legalActions.find(a=>a.actionId===neuralChoice(branch,model,b).actionId)]:b.legalActions;
    let uncertain=false;
    for(const a of legal){
      const child=hydrate(structuredClone(branch.snapshot()));
      child.command(b.revision,a.command);
      const res=finishes(child,depth+1);
      if(res==="survives")return res;
      if(res==="unresolved")uncertain=true;
    }
    return uncertain?"unresolved":"win";
  }
  let outcome="chose another move";
  if(action.command.type==="DECLARE_ATTACK"){
    match.command(v.revision,action.command);
    outcome=finishes(match,0);
  }
  return {leader:g.name,revision:v.revision,selected:action.summary,outcome,nodes,
    heldOutFromImitation:audit.sources.some(s=>s.group===g.seed)};
});
const out={modelSha256:sha256,heldGames:groups.size,heldChoices:audit.rows.length,
  correct:summaries.reduce((s,g)=>s+g.correct,0),gameWeightedAccuracy:summaries.reduce((s,g)=>s+g.correct/g.count,0)/groups.size,
  gameWeightedLogLoss:summaries.reduce((s,g)=>s+g.logLoss/g.count,0)/groups.size,drills,...(attackTargeting.windows?{attackTargeting}:{})};
writeFileSync(output,JSON.stringify(out,null,2)+"\n");console.log(JSON.stringify(out));
