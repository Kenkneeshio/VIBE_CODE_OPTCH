import {readFileSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {neuralChoice,neuralScore,loadNeuralPolicy} from "../neural-controller.mjs";
import {publicBattle,encodeDecision} from "../neural-features.mjs";
import {menuFingerprint,sha256} from "./neural-ledger.mjs";

const [baseFile,candidateFile,capture,labeled,output]=process.argv.slice(2);
if(!output)throw Error("Usage: node scripts/neural-risk-audit.mjs base.json candidate.json capture.jsonl risk-labels.jsonl output.json");
const {model:base,sha256:baseSha}=loadNeuralPolicy(baseFile),{model:candidate,sha256:candidateSha}=loadNeuralPolicy(candidateFile);
assert.equal(candidate.auxiliaryTerminalRisk.baseSha256,baseSha);
const read=f=>JSON.parse(readFileSync(f));
const cardDB=read("data/cards.json"),deckText=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger").text;
const deck=catalogDeck(readDeck(deckText,cardDB,read("data/oppp-print-codes.json"),new Set(Object.keys(cardDB))));
const frozen=read("data/local-action-policy.json");
const riskBytes=readFileSync(labeled),ledgerBytes=readFileSync(capture+".ledger.jsonl"),cmeta=read(capture+".meta.json");
assert.equal(sha256(ledgerBytes),cmeta.ledgerSha256);
assert.equal(sha256(riskBytes),read(labeled+".meta.json").dataSha256);
const windows=new Set(riskBytes.toString("utf8").trim().split("\n").map(s=>JSON.parse(s)).filter(r=>r.kind==="urgent"&&r.risk).map(r=>r.group+"/"+r.revision));
function clone(m){
  const s=m.snapshot();
  return hydrate({...s,state:structuredClone(s.state),trace:s.trace.slice()});
}
function resolvePolicy(match,model){
  const fork=clone(match),initial=fork.observe(),seat=initial.activePlayer,b=publicBattle(fork);
  let v=initial,steps=0;
  while(!v.winner && publicBattle(fork).attackerInstanceId===b.attackerInstanceId && steps<28){
    steps++;
    v=v.activePlayer===seat?fork.act(v.revision,neuralChoice(fork,model).actionId):fork.bot(true,frozen,false,false,false,false,0);
  }
  if(v.winner && v.winner!==seat)return steps===1?"immediateLoss":"laterLoss";
  if(!publicBattle(fork).attackerInstanceId||v.winner===seat)return "survived";
  return "unresolved";
}
function allResponsesLose(match,limit=96){
  // Enumerate legal responses. If the tree exceeds the cap, reaches an opponent
  // decision, or yields a surviving continuation, decline to certify unavoidable loss.
  const initial=match.observe(),seat=initial.activePlayer,original=publicBattle(match);
  let visited=0;
  function visit(m){
    if(++visited>limit)return null;
    const v=m.observe(),battle=publicBattle(m);
    if(v.winner)return v.winner!==seat;
    if(!battle.attackerInstanceId || battle.attackerInstanceId!==original.attackerInstanceId)return false;
    if(v.activePlayer!==seat)return null;
    if(!v.legalActions.length)return null;
    let unknown=false;
    for(const action of v.legalActions){
      if(visited>=limit)return null;
      const branch=clone(m);branch.act(v.revision,action.actionId);
      const loss=visit(branch);
      if(loss===false)return false;
      if(loss===null)unknown=true;
    }
    return unknown?null:true;
  }
  return visit(match);
}
const result={baseSha,candidateSha,capture:cmeta.seed,windows:0,before:{},after:{},paired:{},impossibleAudit:{proved:0,riskFlags:0,unknown:0}};
for(const line of ledgerBytes.toString("utf8").trim().split("\n")){
  const game=JSON.parse(line),m=createCatalogMatch(deck,deck,game.seed,game.first,game.menuRevision,game.identicalOrder??false);
  let v=m.observe();
  for(const a of game.actions){
    assert.equal(menuFingerprint(v),a.menu);assert.equal(a.seat,v.activePlayer);
    if(windows.has(game.seed+"/"+v.revision)){
      result.windows++;
      const [before,after]=[base,candidate].map(model=>resolvePolicy(m,model));
      result.before[before]=(result.before[before]??0)+1;
      result.after[after]=(result.after[after]??0)+1;
      result.paired[before+"/"+after]=(result.paired[before+"/"+after]??0)+1;
    }else if(v.battleStep==="COUNTER_STEP" && v.self.lifeCount===0 && v.legalActions.length>1){
      const b=publicBattle(m),pass=v.legalActions.findIndex(a=>a.command.type==="PASS");
      if(pass>=0 && b.targetInstanceId===v.self.leader.instanceId && b.attackerPower>=b.defenderPower){
        const impossible=allResponsesLose(m);
        if(impossible===true){
          const f=encodeDecision(v,b,candidate.encoderVersion)[pass];
          const delta=neuralScore(base,f)-neuralScore(candidate,f);
          result.impossibleAudit.proved++;
          result.impossibleAudit.riskFlags+=Number(delta>=candidate.auxiliaryTerminalRisk.maxPenalty/2);
        }else result.impossibleAudit.unknown++;
      }
    }
    v=m.act(v.revision,v.legalActions[a.index].actionId);
  }
  assert.equal(v.winner,game.winner);
}
assert.equal(result.windows,windows.size);
writeFileSync(resolve(output),JSON.stringify(result,null,2));
console.log(JSON.stringify(result));
