import {createHash} from "node:crypto";
import {availableParallelism} from "node:os";
import {createWriteStream,readFileSync} from "node:fs";
import {writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {finished} from "node:stream/promises";
import {isMainThread,parentPort,workerData} from "node:worker_threads";
import {encodeDecision,encoderVersion,publicBattle} from "../neural-features.mjs";
import {loadNeuralPolicy,neuralChoice} from "../neural-controller.mjs";
import {menuFingerprint,sourceProvenance} from "./neural-ledger.mjs";
import {runCollection} from "./neural-pool.mjs";

const bytes=path=>readFileSync(new URL("../"+path,import.meta.url));
const read=path=>JSON.parse(bytes(path));
const sha=data=>createHash("sha256").update(data).digest("hex");
const frozenPolicy=bytes("data/local-action-policy.json");
const policy=JSON.parse(frozenPolicy);
const teacher=match=>match.bot(true,policy,false,false,false,false,0);
const list=read("public/preloaded-decks.json").find(deck=>deck.name==="Gol D. Roger");
const totals=["moves","decisions","disagreements","branches","branchOverrides","studentWins","verifiedRescues"];

async function collect({shard,workers,games,seed,directory,student,studentSha,teacherSha,maxBranches}){
  const {createCatalogMatch,catalogDeck,hydrate}=await import("../catalog-game.mjs");
  const {readDeck}=await import("../deck-box.mjs");
  const {model,sha256}=loadNeuralPolicy(student);
  if(sha256!==studentSha || sha(frozenPolicy)!==teacherSha)throw Error("Training policy changed during collection");
  const scoreBranch=maxBranches?(await import("./neural-branch.mjs")).branchDecision:null;
  const cards=read("data/cards.json"),deck=catalogDeck(readDeck(list.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));
  const stream=createWriteStream(join(directory,shard+".jsonl"));
  const ledger=createWriteStream(join(directory,shard+".ledger.jsonl"));
  const result=Object.fromEntries(totals.map(key=>[key,0]));
  let completed=0;
  try {
    for(let game=shard;game<games;game+=workers){
      const group=seed+"/"+game,seat=game%2===0?"p1":"p2",identicalOrder=game%4>=2;
      const match=createCatalogMatch(deck,deck,group,"p1",4,identicalOrder);
      let view=match.observe(),ply=0,branches=0;
      const rows=[],actions=[];
      function record(before,after,index){
        const command=match.trace.at(-1).command;
        index??=before.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(command));
        if(index<0 || !before.legalActions[index])throw Error("Unindexed executed command at "+group+"/"+ply);
        actions.push({seat:before.activePlayer,revision:before.revision,index,command,menu:menuFingerprint(before)});
        return after;
      }
      while(!view.winner && ++ply<=2000){
        if(!view.legalActions.length)throw Error("No offered move at "+group+"/"+ply);
        if(view.activePlayer!==seat){view=record(view,teacher(match));continue;}
        if(view.legalActions.length===1){view=record(view,match.act(view.revision,view.legalActions[0].actionId),0);continue;}
        const snap=match.snapshot();
        const fork=hydrate({...snap,state:structuredClone(snap.state),trace:snap.trace.slice()});
        teacher(fork);
        const cmd=JSON.stringify(fork.trace.at(-1).command);
        const teacherChosen=view.legalActions.findIndex(a=>JSON.stringify(a.command)===cmd);
        const studentChoice=neuralChoice(match,model);
        const played=view.legalActions.findIndex(a=>a.actionId===studentChoice.actionId);
        if(teacherChosen<0 || played<0)throw Error("Choice missing from legal menu at "+group+"/"+ply);
        const features=encodeDecision(view,publicBattle(match));
        result.dimension=features[0].length;
        let branch;
        if(teacherChosen!==played){
          result.disagreements++;
          if(branches<maxBranches && !view.prompt && view.phase==="MAIN" && Math.min(view.self.lifeCount,view.opponent.lifeCount)<=2){
            branch=scoreBranch(match,teacherChosen,played,{seed:group+"/"+ply,samples:3,candidates:3});
            if(branch.comparisons?.length){branches++;result.branches++;if(branch.chosen!==teacherChosen)result.branchOverrides++;}
          }
        }
        const chosen=branch?.chosen??teacherChosen;
        const candidate=view.legalActions[chosen].command;
        const battle=publicBattle(match);
        const possibleRescue=chosen===teacherChosen && played!==chosen && view.battleStep==="COUNTER_STEP" &&
          view.legalActions[played].command.type==="PASS" && ["USE_COUNTER","USE_COUNTER_EVENT"].includes(candidate.type) &&
          candidate.counterTargetInstanceId===view.self.leader.instanceId && battle.targetInstanceId===view.self.leader.instanceId &&
          view.self.lifeCount===0 && battle.attackerPower>=battle.defenderPower;

        rows.push({game,group,ply,seat:seat==="p1"?0:1,phase:view.phase,source:"dagger",features,chosen,teacherChosen,played,...(branch?{branch}:{})});
        view=record(view,match.act(view.revision,studentChoice.actionId),played);
        if(possibleRescue && view.winner && view.winner!==seat){
          // Some legal rescues need another symbol counter or an Event's target prompt.
          // Follow the frozen teacher only inside this same battle, verifying resolution.
          let defended=fork.observe(),currentBattle=publicBattle(fork),steps=1;
          let highestDefense=currentBattle.defenderPower??0;
          while(steps<24 && !defended.winner && currentBattle.attackerInstanceId===battle.attackerInstanceId &&
                currentBattle.targetInstanceId===battle.targetInstanceId && defended.turn===view.turn){
            defended=teacher(fork);currentBattle=publicBattle(fork);steps++;
            highestDefense=Math.max(highestDefense,currentBattle.defenderPower??0);
          }
          if(!defended.winner && !currentBattle.attackerInstanceId && highestDefense>battle.attackerPower){
            rows.at(-1).terminalRescue={method:"resolved-zero-life-leader-counter-v1",studentWinner:view.winner,
              defendedSeat:seat,resolvedWinner:null,teacherIndex:teacherChosen,playedIndex:played,
              attackingPower:battle.attackerPower,defendedPower:highestDefense,defenseSteps:steps};
            result.verifiedRescues++;
          }
        }
      }
      if(!view.winner)throw Error("Unfinished training deal "+group);
      const replay={seed:group,game,identicalOrder,first:"p1",studentSeat:seat,menuRevision:4,winner:view.winner,finalRevision:view.revision,actions};
      if(!ledger.write(JSON.stringify(replay)+"\n"))await once(ledger,"drain");
      const outcome=Number(view.winner===seat);
      result.studentWins+=outcome;result.moves+=ply;result.decisions+=rows.length;
      for(const row of rows)if(!stream.write(JSON.stringify({...row,outcome})+"\n"))await once(stream,"drain");
      if(++completed%8===0 || game+workers>=games)parentPort.postMessage({completed});
    }
    stream.end();ledger.end();await Promise.all([finished(stream),finished(ledger)]);
  } finally {stream.destroy();ledger.destroy();}
  return {...result,menuRevision:4};
}

if(!isMainThread){
  const result=await collect(workerData);
  await writeFile(join(workerData.directory,workerData.shard+".json"),JSON.stringify(result));
} else {
  const games=Number(process.argv[2]??128),workers=Number(process.argv[3]??Math.min(4,availableParallelism(),games));
  const seed=process.argv[4]??"neural/corrections-v0",output=resolve(process.argv[5]??".cache/neural/corrections.jsonl");
  const student=resolve(process.argv[6]??"data/neural/localopaimodelv0/model.json"),maxBranches=Number(process.argv[7]??0);
  if(!Number.isSafeInteger(maxBranches)||maxBranches<0)throw Error("Invalid branch budget");
  const {sha256:studentSha,model}=loadNeuralPolicy(student),teacherSha=sha(frozenPolicy);
  await runCollection(new URL(import.meta.url),{games,workers,seed,output,totals,ledger:true,
    options:{student,studentSha,teacherSha,maxBranches},
    metadata:{source:"dagger",identicalOrder:"alternating-seat-pairs-v1",provenance:sourceProvenance(),studentSha,studentEncoder:model.encoderVersion,teacherSha,engineVersion:policy.version,encoderVersion,
      deckTextSha256:sha(list.text),catalogSha256:sha(bytes("data/cards.json")),maxBranches,visibility:"standard",
      labels:"chosen=branch-preferred or teacher; teacherChosen=teacher; played=student; outcome=actual student's terminal result"}});
}
