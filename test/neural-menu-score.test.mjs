import test from "node:test";
import assert from "node:assert/strict";
import {loadNeuralPolicy,neuralScore,neuralScores,evaluationMenu} from "../neural-controller.mjs";
import {encodeDecision} from "../neural-features.mjs";
import {fileURLToPath} from "node:url";

test("a deterministic evaluation tries a different move after two declined activations",()=>{
  const effect={type:"ACTIVATE_EFFECT",cardInstanceId:"c1",effectId:"optional"};
  const choices=[effect,{...effect,cardInstanceId:"c2"},{type:"ADVANCE_PHASE"}].map(command=>({command}));
  const view={phase:"MAIN",turn:4,activePlayer:"p2",legalActions:choices};
  const trace=[effect,{type:"PASS"},effect,{type:"PASS"}].map(command=>({turn:4,player:"p2",command}));
  assert.deepEqual(evaluationMenu({trace},view).legalActions,choices.slice(1));
  const alternate=choices[1].command;
  const alternating=[effect,alternate,effect,alternate].flatMap(command=>[
    {command,turn:4,player:"p2"},{command:{type:"PASS"},turn:4,player:"p2"}]);
  assert.deepEqual(evaluationMenu({trace:alternating},view).legalActions,choices.slice(2));
  assert.equal(view.legalActions.length,3);
  assert.equal(evaluationMenu({trace:trace.slice(0,2)},view),view);
  assert.equal(evaluationMenu({trace}, {...view,activePlayer:"p1"}).legalActions,choices);
  assert.equal(evaluationMenu({trace}, {...view,turn:5}).legalActions,choices);
});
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
