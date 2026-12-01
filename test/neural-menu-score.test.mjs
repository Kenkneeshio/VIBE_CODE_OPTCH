import test from "node:test";
import assert from "node:assert/strict";
import {loadNeuralPolicy,neuralScore,neuralScores} from "../neural-controller.mjs";
import {encodeDecision} from "../neural-features.mjs";
import {fileURLToPath} from "node:url";
test("batched menu scoring preserves every scalar score across both public encoders",()=>{
  const base=fileURLToPath(new URL("../data/neural/localopaimodelv0/",import.meta.url));
  for(const file of ["model.json","history/cafc18a58dc5/model.json"]){
    const {model}=loadNeuralPolicy(base+file);
    const leader={instanceId:"a",cardNumber:"OP13-003",power:5000};
    const seat={leader,hand:[],board:[],lifeCount:3,deckCount:35,handCount:4,activeDon:2};
    const actions=[{type:"DECLARE_ATTACK",attackerInstanceId:"a",targetInstanceId:"b"},{type:"ADVANCE_PHASE"}];
    const v={turn:6,phase:"MAIN",activePlayer:"p1",turnPlayer:"p1",self:seat,opponent:{...seat,leader:{...leader,instanceId:"b"}},
      legalActions:actions.map(command=>({command,summary:command.type}))};
    const menu=encodeDecision(v,{},model.encoderVersion);
    assert.deepEqual(neuralScores(model,menu),menu.map(x=>neuralScore(model,x)));
  }
});
