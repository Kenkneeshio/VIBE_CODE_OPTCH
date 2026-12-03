import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";

const read=f=>JSON.parse(readFileSync(f)), root="data/training/r018-threeway-20261202-astra/";
const cards=read("data/cards.json"), prints=read("data/oppp-print-codes.json"), ids=new Set(Object.keys(cards));
const codes=new Map([...ids].sort().map((c,i)=>[c,i+1]));
const schedule=read(root+"schedule.json"), fixtures=[];
function board(p,id){return [p.leader,...p.characters].find(c=>c?.instanceId===id);}
function active(p){return p.donCostArea.filter(d=>d.state==="ACTIVE").length;}
for(const [i,game] of schedule.games.entries()){
  const d=catalogDeck(readDeck(schedule.decks[i].text,cards,prints,ids));
  const m=createCatalogMatch(d,d,game.seed,schedule.first,schedule.optionsVersion,schedule.identicalOrder);
  const entries=gunzipSync(readFileSync(root+"game-"+(i+1)+".jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
  for(const e of entries){
    const v=m.observe(), before=m.snapshot().state, cmd=e.command,seat=e.seat==="p1"?0:1;
    assert(v.legalActions.some(a=>JSON.stringify(a.command)===JSON.stringify(cmd)));
    m.command(e.revision,cmd);
    const after=m.snapshot().state;
    const add=(op,input,expected)=>fixtures.push({game:i+1,revision:e.revision,op,input,expected});
    if(cmd.type==="ATTACH_DON"){
      const p=before.players[seat],q=after.players[seat],id=cmd.targetInstanceId;
      add("attach",[active(p),board(p,id).attachedDon.length,cmd.count],[active(q),board(q,id).attachedDon.length]);
    }else if(cmd.type==="DECLARE_ATTACK"){
      const id=cmd.attackerInstanceId, p=board(before.players[seat],id),q=board(after.players[seat],id);
      add("attack",[Number(p.state==="ACTIVE"),0,0],[Number(q?.state==="ACTIVE"),Number(after.turn.battle?.attackerInstanceId===id)]);
    }else if(cmd.type==="ADVANCE_PHASE" && after.turn.number===before.turn.number+1){
      const s=after.turn.activePlayerIndex,p=before.players[s],q=after.players[s];
      // First player's first turn skips the draw. Ordinary turn draws use the top card.
      if(after.turn.number>1 && p.deck.length && !after.pendingPrompt && after.status!=="FINISHED"){
        const added=q.hand.filter(c=>!p.hand.some(x=>x.instanceId===c.instanceId));
        add("draw",[p.deck.length,p.hand.length,codes.get(p.deck[0].cardId)],
          [q.deck.length,q.hand.length,added.length===1?codes.get(added[0].cardId):0]);
      }
    }
  }
  assert.equal(m.observe().winner,read(root+"results.json").games[i].winnerSeat);
}
process.stdout.write(JSON.stringify(fixtures));
