import {createWriteStream,readFileSync} from "node:fs";
import {mkdir,rename,writeFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {dirname,resolve} from "node:path";
import {once} from "node:events";
import {finished} from "node:stream/promises";
import {pathToFileURL} from "node:url";
import {catalogDeck,createCatalogMatch,hydrate} from "../catalog-game.mjs";
import {readDeck} from "../deck-box.mjs";
import {encodeDecision,encoderVersion,publicBattle} from "../neural-features.mjs";
import {menuFingerprint,sourceProvenance,sha256} from "./neural-ledger.mjs";

const read=path=>JSON.parse(readFileSync(path));
const frozen=read("data/local-action-policy.json");
const cards=read("data/cards.json"),roger=read("public/preloaded-decks.json").find(d=>d.name==="Gol D. Roger");
const deck=catalogDeck(readDeck(roger.text,cards,read("data/oppp-print-codes.json"),new Set(Object.keys(cards))));

function branch(match,view,index){
  const snapshot=match.snapshot();
  const fork=hydrate({...snapshot,state:structuredClone(snapshot.state),trace:snapshot.trace.slice()});
  let observed=fork.act(view.revision,view.legalActions[index].actionId);
  const seat=view.activePlayer, attack=publicBattle(match);
  if(observed.winner && observed.winner!==seat)return "immediate-loss";
  let steps=0;
  // Verify survival through resolution using the same frozen, ordinary-visibility responder.
  while(!observed.winner && publicBattle(fork).attackerInstanceId===attack.attackerInstanceId && ++steps<=25){
    observed=fork.bot(true,frozen,false,false,false,false,0);
  }
  if(observed.winner===seat || (!observed.winner && !publicBattle(fork).attackerInstanceId))return "survived";
  return "unknown";
}

function defensiveChoices(view){
  const relevant=[],groups=new Set(),own=[view.self.leader,...view.self.board];
  for(const [index,{command}] of view.legalActions.entries()){
    if(command.type==="PASS"){relevant.unshift(index);continue;}
    if(!["USE_COUNTER","USE_COUNTER_EVENT"].includes(command.type))continue;
    const card=view.self.hand.find(c=>c.instanceId===command.cardInstanceId);
    const target=own.find(c=>c.instanceId===command.counterTargetInstanceId);
    // Same identity copies with the same target and effective values are interchangeable here.
    const key=JSON.stringify([command.type,card?.cardNumber,card?.counter,card?.cost,
      target===view.self.leader,target?.cardNumber,target?.power]);
    if(groups.has(key))continue;
    groups.add(key);
    if(target===view.self.leader)relevant.push(index);
  }
  return relevant;
}

async function extract(output,inputs){
  const path=resolve(output);
  await mkdir(dirname(path),{recursive:true});
  const stream=createWriteStream(path+".partial");
  const seen=new Set(),sources=[];
  const modes={normal:0,matched:0};
  const resources={urgent:0,neutralBattle:0,otherPhase:0,unavoidableOrUnproven:0,actions:0,rows:0};
  async function emit(group,mode,view,kind,vectors,index,risk,evidence){
    const row={group,mode,revision:view.revision,seat:view.activePlayer,phase:view.phase,
      kind,chosen:index,menuSize:view.legalActions.length,risk,evidence,x:vectors[index]};
    if(!stream.write(JSON.stringify(row)+"\n"))await once(stream,"drain");
    resources.rows++;
  }
  try{
    for(const input of inputs){
      const ledger=readFileSync(input+".ledger.jsonl"),meta=read(input+".meta.json");
      assert.ok(meta.replayVerification?.verified);
      assert.equal(meta.provenance.rulesMenuSha256,sourceProvenance().rulesMenuSha256);
      assert.equal(sha256(ledger),meta.ledgerSha256);
      assert.equal(sha256(roger.text),meta.deckTextSha256);
      assert.equal(sha256(readFileSync("data/local-action-policy.json")),meta.teacherSha);
      sources.push({seed:meta.seed,games:meta.games,ledgerSha256:meta.ledgerSha256});
      for(const line of ledger.toString("utf8").trim().split(/\r?\n/)){
        const game=JSON.parse(line),group=game.seed;
        assert.ok(!seen.has(group),"Duplicate training deal: "+group);seen.add(group);
        const matched=game.identicalOrder??false,mode=matched?"matched":"normal";
        if(meta.identicalOrder)assert.equal(matched,game.game%4>=2);
        modes[mode]++;
        const m=createCatalogMatch(deck,deck,group,game.first,game.menuRevision,matched);
        let v=m.observe();
        for(const a of game.actions){
          assert.equal(a.menu,menuFingerprint(v));assert.equal(a.seat,v.activePlayer);assert.equal(a.revision,v.revision);
          assert.equal(JSON.stringify(v.legalActions[a.index].command),JSON.stringify(a.command));
          const battle=publicBattle(m),multiple=v.legalActions.length>1;
          if(multiple && v.battleStep==="COUNTER_STEP"){
            const ids=defensiveChoices(v);
            const pass=ids.find(i=>v.legalActions[i].command.type==="PASS");
            if(pass!==undefined){
              const leader=battle.targetInstanceId===v.self.leader.instanceId;
              const urgent=leader && v.self.lifeCount===0 && battle.attackerPower>=battle.defenderPower;
              if(urgent){
                const answers=ids.map(i=>[i,branch(m,v,i)]);
                const survived=answers.some(([,s])=>s==="survived");
                const fatal=answers.some(([i,s])=>i===pass && s==="immediate-loss");
                if(survived && fatal){
                  resources.urgent++;
                  const x=encodeDecision(v,battle);
                  for(const [i,s] of answers)if(s!=="unknown")await emit(group,mode,v,"urgent",x,i,Number(s==="immediate-loss"),s);
                }else resources.unavoidableOrUnproven++;
              }else if(v.revision%4===0 || (leader && v.self.lifeCount===0)){
                const x=encodeDecision(v,battle);
                let added=false;
                for(const i of [pass,...ids.filter(i=>i!==pass).slice(0,1)]){
                  if(branch(m,v,i)==="survived"){
                    await emit(group,mode,v,"neutralBattle",x,i,0,"survived");added=true;
                  }
                }
                if(added)resources.neutralBattle++;
              }
            }
          }else if(multiple && v.revision%19===0){
            // A nonterminal real play provides neutral calibration samples outside counter windows.
            const snap=m.snapshot(),index=a.index,fork=hydrate({...snap,state:structuredClone(snap.state),trace:snap.trace.slice()});
            const after=fork.act(v.revision,v.legalActions[index].actionId);
            if(!after.winner){
              await emit(group,mode,v,"otherPhase",encodeDecision(v,battle),index,0,"observed-nonterminal");
              resources.otherPhase++;
            }
          }
          v=m.act(v.revision,v.legalActions[a.index].actionId);resources.actions++;
        }
        assert.equal(v.winner,game.winner);assert.equal(v.revision,game.finalRevision);
      }
      console.log("Extracted "+inputs.indexOf(input)+" · "+meta.seed+" · "+resources.urgent+" cumulative avoidable windows");
    }
    stream.end();await finished(stream);await rename(path+".partial",path);
    const metadata={encoderVersion,sources,modes,...resources,dataSha256:sha256(readFileSync(path))};
    await writeFile(path+".meta.json",JSON.stringify(metadata,null,2));
    console.log(JSON.stringify(metadata));
  }finally{stream.destroy();}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [output,...inputs]=process.argv.slice(2);
  if(!output || !inputs.length)throw Error("Usage: node scripts/neural-risk-labels.mjs output.jsonl capture.jsonl [...]");
  await extract(output,inputs);
}
