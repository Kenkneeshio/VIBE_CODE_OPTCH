// Read-only verification of a complete game against its original frozen pool.
import {readFileSync} from "node:fs";
import {gunzipSync,inflateRawSync,zstdDecompressSync} from "node:zlib";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createCatalogMatch} from "../catalog-game.mjs";
import {createBuddyMatch} from "../buddy-match.mjs";
import {historyPolicyView,readFrozenPool} from "./dual-history-rollout.mjs";
import {newPublicHistory,rememberPublicAction,encodeHistoryDecision} from "../history-features.mjs";

function featureBytes(view) {
  if(view.codec==="deflate-f32-v1")return inflateRawSync(Buffer.from(view.features,"base64"));
  if(view.codec==="zstd-f32-v1")return zstdDecompressSync(Buffer.from(view.features,"base64"));
  if(view.codec)throw Error("Unrecognized saved feature codec");
  return Buffer.concat(["base","context","options"].map(key=>Buffer.from(view[key],"base64")));
}
export function verifyHistoryGame(pool,game) {
  if(game.poolHash!==pool.poolHash || game.rulesVersion!==pool.rulesVersion || game.encoder!==pool.encoder ||
    (game.deckOrderHash && game.deckOrderHash!==pool.deckOrderHash)) throw Error(game.id+" manifest mismatch");
  const decks=game.deckIndices.map(i=>pool.decks[i]);
  const match=game.format==="duel"?createCatalogMatch(...decks,game.seed,"coin",4,false,game.first):
    createBuddyMatch(decks,game.seed,game.first);
  const history=newPublicHistory(),decisions=new Map((game.decisions??[]).map(d=>[d.revision,d]));
  const train=game.candidateSide===undefined;
  let view=match.observe(false,true),verified=0;
  for(const e of game.trace) {
    const cmd=view.legalActions[e.choice]?.command,prior=decisions.get(e.revision);
    if(view.revision!==e.revision || view.activePlayer!==e.seat || view.phase!==e.phase ||
      view.legalActions.length!==e.legal || JSON.stringify(cmd)!==JSON.stringify(e.command))
      throw Error(game.id+" trace diverged at move "+e.revision);
    const menu=historyPolicyView(match,view,game.policyMenuVersion??0);
    const policy=menu===view?{choice:e.choice,legal:e.legal}:e.policyMenu;
    if(!policy || (menu===view && e.policyMenu) || menu.legalActions.length!==policy.legal ||
      menu.legalActions[policy.choice]!==view.legalActions[e.choice])throw Error(game.id+" policy menu diverged at "+e.revision);
    if(train && policy.legal>1 && !prior)throw Error(game.id+" missing policy input at "+e.revision);
    if(prior) {
      const features=encodeHistoryDecision(menu,history);
      if(prior.index!==policy.choice||prior.seat!==e.seat||prior.actions!==policy.legal||!featureBytes(features).equals(featureBytes(prior)))
        throw Error(game.id+" policy input diverged at move "+e.revision);
      verified++;
    }
    const next=match.command(e.revision,cmd);
    rememberPublicAction(history,view,cmd,match.trace.at(-1).action);
    view=next??match.observe(false,true);
  }
  if(view.winner?.replace(/^Team /,"")!==game.winner||view.firstPlayer!==game.firstPlayer||
    verified!==decisions.size||history.length!==game.moves)throw Error(game.id+" terminal result or length differs");
  return {id:game.id,winner:game.winner,moves:game.moves,decisions:verified};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [format,path,...files]=process.argv.slice(2);
  if(!files.length)throw Error("Expected FORMAT FROZEN-POOL.json.gz GAME.json.gz [...]");
  const pool=readFrozenPool(path,format);
  for(const f of files) {
    const result=verifyHistoryGame(pool,JSON.parse(gunzipSync(readFileSync(f))));
    console.log(JSON.stringify(result));
  }
}
