import test from "node:test";
import assert from "node:assert/strict";
import {checkPlayerCommand} from "../player-command-rules.mjs";
const setup=options=>({players:[{leader:{instanceId:"captain",attachedDon:[{instanceId:"d1"},{instanceId:"d2"}]},characters:[{instanceId:"ally"},null,null,null,null]}],pendingPrompt:{options}});
test("DON!! transfers must use distinct attached cards and eligible source and target",()=>{
 const state=setup({promptType:"REDISTRIBUTE_DON",validSourceCardIds:["captain"],validTargetCardIds:["ally"],maxTransfers:2});
 const t={fromCardInstanceId:"captain",toCardInstanceId:"ally",donInstanceId:"d1"};
 const check=transfers=>checkPlayerCommand(state,0,{type:"REDISTRIBUTE_DON",transfers});
 check([]);check([t,{...t,donInstanceId:"d2"}]);
 for(const invalid of [[t,t],[{...t,donInstanceId:"unattached"}],[{...t,toCardInstanceId:"opponent"}]])assert.throws(()=>check(invalid));
});
test("players may pick any free slot; occupied slots become replaceable when the field is full",()=>{
 const state=setup({});const place=position=>checkPlayerCommand(state,0,{type:"PLAY_CARD",position});
 place(1);place(4);assert.throws(()=>place(0));assert.throws(()=>place(5));
 state.players[0].characters.fill({instanceId:"occupied"});place(0);place(4);
});
test("an order that goes to the bottom cannot be sent to top through a direct command",()=>{
 const state=setup({promptType:"ARRANGE_TOP_CARDS",restDestination:"BOTTOM",canSendToBottom:true});
 const submit=destination=>checkPlayerCommand(state,0,{type:"ARRANGE_TOP_CARDS",destination});
 submit("bottom");assert.throws(()=>submit("top"));
 state.pendingPrompt.options.restDestination="TOP_OR_BOTTOM";submit("top");submit("bottom");
});
test("fixed search destinations override the legacy canSendToBottom hint",async()=>{
 const {deckDestinations}=await import("../public/deck-destinations.mjs");
 for(const [fixed,hint,expected] of [["TOP",true,"top"],["BOTTOM",false,"bottom"]]){
  const prompt={promptType:"ARRANGE_TOP_CARDS",restDestination:fixed,canSendToBottom:hint};
  assert.deepEqual(deckDestinations(prompt),[expected]);
  checkPlayerCommand(setup(prompt),0,{type:"ARRANGE_TOP_CARDS",destination:expected});
  assert.throws(()=>checkPlayerCommand(setup(prompt),0,{type:"ARRANGE_TOP_CARDS",destination:expected==="top"?"bottom":"top"}));
 }
});
