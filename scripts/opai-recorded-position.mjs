import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {catalogDeck,createCatalogMatch} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
const load=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url)));
export function recordedPosition(){
  const schedule=load("scripts/astra-mirror-30.json"), setup=schedule.games[0];
  const list=schedule.decks.find(d=>d.leader===setup.leader);
  const cards=load("data/cards.json");
  const deck=catalogDeck(readDeck(list.text,cards,load("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const match=createCatalogMatch(deck,deck,setup.seed,"coin",1);
  const records=gunzipSync(readFileSync(new URL("../data/training/astra-mirror-30.jsonl.gz",import.meta.url)))
    .toString().trim().split("\n").map(JSON.parse).filter(r=>r.game===0);
  let fixture;
  for(const r of records){
    const view=match.observe();
    if(r.source==="local" && view.phase==="MAIN" && view.legalActions.length>1)
      fixture={snapshot:structuredClone(match.snapshot()),recorded:r.command,seed:setup.seed,deck:list.text};
    let cmd=r.command;
    if(cmd.type==="USE_COUNTER")cmd={...cmd,counterTargetInstanceId:match.snapshot().state.turn.battle.targetInstanceId};
    match.command(r.revision,cmd);
  }
  if(!fixture || match.observe().winner!==setup.astraSeat)throw Error("Expected a completed Astra win");
  return fixture;
}
