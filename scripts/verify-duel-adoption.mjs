// Verify winners by replaying the confirmation's frozen rules, independent of its score report.
import {createHash} from "node:crypto";
import {readFileSync,realpathSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {gunzipSync} from "node:zlib";

const folder=realpathSync(process.argv[2]),specs=JSON.parse(readFileSync(0,"utf8"));
const local=(...pieces)=>{
  const file=resolve(folder,...pieces);
  if(realpathSync(file)!==file)throw Error("Unexpected redirected confirmation artifact "+file);
  return file;
};
const worker=await import(pathToFileURL(local("implementation","scripts","dual-history-rollout.mjs")).href);
const engine=await import(pathToFileURL(local("implementation","catalog-game.mjs")).href);
const pool=worker.readFrozenPool(local("pools","duel-pool.json.gz"),"duel");
const traces=JSON.parse(readFileSync(local("traces.json"),"utf8")),rows=[];
for(const spec of specs) {
  if(!/^pair\d{3}-[01]$/.test(spec.id))throw Error("Invalid scheduled game ID");
  const name=spec.id+".json.gz",bytes=readFileSync(local("games",name));
  if(createHash("sha256").update(bytes).digest("hex")!==traces[name])throw Error("Trace file changed "+name);
  const g=JSON.parse(gunzipSync(bytes));
  const check=(condition,label)=>{if(!condition)throw Error(g.id+" "+label);};
  for(const k of ["id","seed","first","candidateSide","pair","deckIndices"])
    check(JSON.stringify(spec[k])===JSON.stringify(g[k]),"schedule mismatch "+k);
  for(const k of ["format","poolHash","deckOrderHash","rulesVersion","encoder"])
    check(g[k]===pool[k],"manifest mismatch "+k);
  const m=engine.createCatalogMatch(...spec.deckIndices.map(i=>pool.decks[i]),spec.seed,"coin",4,false,spec.first);
  let v=m.observe(),moves=0;
  for(const e of g.trace){
    const action=v.legalActions[e.choice];
    check(v.phase!=="finished" && v.revision===moves && e.revision===moves && v.activePlayer===e.seat &&
      v.phase===e.phase && (v.turnSequence??v.turn)===e.turn && v.legalActions.length===e.legal &&
      action && JSON.stringify(action.command)===JSON.stringify(e.command),"illegal or divergent move "+moves);
    const menu=worker.historyPolicyView(m,v,g.policyMenuVersion??0);
    if(menu===v)check(!e.policyMenu,"unexpected policy menu at "+moves);
    else check(e.policyMenu?.legal===menu.legalActions.length && menu.legalActions[e.policyMenu.choice]===action,
      "invalid scored-menu choice at "+moves);
    const next=m.command(v.revision,action.command);
    check(m.trace.at(-1).action===(e.action??e.command.type),"wrong accepted action at "+moves);
    v=next??m.observe();
    moves++;
  }
  check(moves>0 && g.moves===moves && v.phase==="finished" && v.firstPlayer===g.firstPlayer &&
    (v.turnSequence??v.turn)===g.turn && ["p1","p2","draw"].includes(v.winner) && v.winner===g.winner,
    "terminal state mismatch");
  rows.push({...spec,winner:v.winner,moves,policyMenuVersion:g.policyMenuVersion??0});
}
process.stdout.write(JSON.stringify(rows));
