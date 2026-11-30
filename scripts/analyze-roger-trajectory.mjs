import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import assert from "node:assert/strict";
const read=p=>JSON.parse(readFileSync(p)),cards=read("data/cards.json"),prints=read("data/oppp-print-codes.json");
const last=Number(process.argv[2]??10),report=[];
for(let round=1;round<=last;round++){
  const path="data/training/roger-adaptive-"+String(round).padStart(2,"0");
  const s=read(path+"/schedule.json"),a=read(path+"/analysis.json"),g=s.games[0],deck=catalogDeck(readDeck(s.decks[0].text,cards,prints,new Set(Object.keys(cards))));
  const match=createCatalogMatch(deck,deck,g.seed,s.first,s.optionsVersion);
  const rows=gunzipSync(readFileSync(path+"/actions.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
  const policy={...JSON.parse(gunzipSync(readFileSync("data/policies/"+s.version+".json.gz"))),legalMoveSearch:false};
  const name=seat=>seat===g.astraSeat?"Astra":"OPAI";
  const opening={},firstTen={},firstThreat={},firstNewgate={},checkpoints=[],firstAtZero={},window=[];
  function board(p){
    return {life:p.life.length,hand:p.hand.length,field:p.characters.filter(Boolean).map(c=>cards[c.cardId].name),don:10-p.donDeck.length};
  }
  for(const row of rows){
    const v=match.observe(),turn=v.turn,actor=name(row.seat);
    if(v.prompt?.effectDescription==="PREGAME_MULLIGAN"){
      const alternatives=[];
      for(const option of v.legalActions){
        const branch=hydrate(structuredClone(match.snapshot()));branch.command(v.revision,option.command);
        let future=branch.observe(),steps=0;
        while(!future.winner && steps++<1000)future=branch.bot(true,policy,false,true,true,true,0);
        assert.ok(future.winner);
        alternatives.push({choice:option.command.choiceId,projectedWinner:name(future.winner),turn:future.turn});
      }
      opening[actor]={choice:row.command.choiceId,hand:v.self.hand.map(c=>c.cardNumber),alternatives};
    }
    if(row.command.type==="PLAY_CARD"){
      const card=v.self.hand.find(c=>c.instanceId===row.command.cardInstanceId);
      if(card?.cardNumber==="OP16-003")firstNewgate[actor]??={turn,revision:v.revision};
      if(card?.printedPower>=8000)firstThreat[actor]??={turn,revision:v.revision,card:card.name};
    }
    match.command(v.revision,row.command);
    const state=match.snapshot().state;
    if(state.pregame)continue;
    const positions={};
    for(const [i,p] of state.players.entries()){
      const seat=name(i?"p2":"p1"),b=board(p);
      positions[seat]=b;
      if(b.don===10)firstTen[seat]??={turn,revision:v.revision};
      if(!b.life)firstAtZero[seat]??={turn,revision:v.revision};
    }
    if(window.at(-1)!==v.turnPlayer || !checkpoints.length){
      checkpoints.push({turn,actor:name(v.turnPlayer),at:"seat turn start (first committed action)",positions});window.push(v.turnPlayer);
    }
  }
  assert.ok(match.observe().winner);
  const phases=[[1,2],[3,4],[5,Infinity]].map(([lo,hi])=>{
    const options=a.observations.filter(o=>o.turn>=lo && o.turn<=hi);
    return {from:lo,through:hi===Infinity?"finish":hi,comparisons:options.length,
      changedProjectedWinner:options.filter(o=>o.before!=null && o.after!=null && Math.sign(o.before)!==Math.sign(o.after)).map(o=>o.revision),
      adopted:a.added.filter(o=>o.turn>=lo && o.turn<=hi).map(o=>({turn:o.turn,move:o.revision,selected:o.selected}))};
  });
  report.push({round,winner:a.winner,opening,firstTen,firstThreat,firstNewgate,firstAtZero,checkpoints,phases});
}
console.table(report.map(r=>({game:r.round,opaiHand:r.opening.OPAI?.choice,astraHand:r.opening.Astra?.choice,opai10:r.firstTen.OPAI?.turn,astra10:r.firstTen.Astra?.turn,opaiNewgate:r.firstNewgate.OPAI?.turn,astraNewgate:r.firstNewgate.Astra?.turn,winner:r.winner})));
if(last===10)writeFileSync("data/training/roger-adaptive-trajectory.json",JSON.stringify(report,null,2));
