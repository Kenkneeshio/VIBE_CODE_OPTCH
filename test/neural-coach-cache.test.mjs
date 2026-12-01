import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {encodeDecision,encoderVersion} from "../neural-features.mjs";

test("manual reviews are legal, tied to the exact encoded menu and reusable once",t=>{
  const cwd=mkdtempSync(join(tmpdir(),"opai-review-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const player={leader:{instanceId:"L",cardNumber:"OP13-003",power:5000},board:[],stage:null,
    hand:[],trash:[],lifeCount:4,handCount:0,deckCount:48,activeDon:1,restedDon:0,donDeckCount:9};
  const choices=["KEEP","REDRAW"].map(choice=>({command:{type:"CHOOSE",choice},label:choice}));
  const question={turn:1,phase:"PLAYER_CHOICE",turnPlayer:"p1",seat:"p1",self:player,opponent:player,prompt:null,battle:{},choices};
  const key=createHash("sha256").update(JSON.stringify(question)).digest("hex");
  const features=encodeDecision({...question,activePlayer:"p1",legalActions:choices.map(x=>({command:x.command,summary:x.label}))},{},encoderVersion);
  const position={key,group:"test/1",ply:0,question,features,datasetSha:"fixture"};
  const saveQueue=()=>writeFileSync(join(cwd,"queue.json"),JSON.stringify({modelSha:"fixture",encoderVersion,shortlist:[position]}));
  saveQueue();
  function review(best,runnerUp){
    writeFileSync(join(cwd,"answers.json"),JSON.stringify({teacher:"gpt-6.2-astra",effort:"low",
      reviews:[{key,best,runnerUp,reason:"Test fixture"}]}));
    return spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/neural-coach-cache.mjs",import.meta.url)),
      "queue.json","answers.json"],{cwd,encoding:"utf8"});
  }
  assert.equal(review(0,2).status,1);
  const first=review(1,0);
  assert.equal(first.status,0,first.stderr);
  assert.equal(JSON.parse(first.stdout).added,1);
  assert.equal(JSON.parse(review(1,0).stdout).existing,1);
  assert.equal(review(0,1).status,1);
  position.features[0][0]++;
  saveQueue();
  assert.equal(review(1,0).status,1);
});
