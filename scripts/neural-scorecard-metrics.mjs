import assert from "node:assert/strict";
import {inspectOpportunity} from "../opai-deck-rubric.mjs";
import {reviewGeneralPlay} from "../public/general-play.mjs";

export const rubric=[
 ["win","Paired engine win rate","Games won / completed engine benchmark games","release"],
 ["first","Going-first win rate","Wins going first / completed games going first","release"],
 ["second","Going-second win rate","Wins going second / completed games going second","release"],
 ["gain","Gain over starting model","Candidate wins minus baseline wins / matched seat-swapped deals","release"],
 ["regret","Branch loss rate","Played move lost / decisive paired alternative continuations","replay"],
 ["rescue","Zero-Life rescue declined","Passes / hitting Leader attacks at zero Life with a sufficient legal printed counter","replay"],
 ["overcounter","Unnecessary counter spend","Counters after defender already leads / counter uses","replay"],
 ["counterTarget","Counter target accuracy","Counters targeting the attacked card / targeted counter uses","replay"],
 ["efficient","Single-card counter economy","Minimum sufficient symbol spent / symbol counters with a sufficient single-card option","replay"],
 ["blocker","Blocker conservation","Passes / blocker offers on attacks already below defender power","replay"],
 ["attack","Attack power threshold","Attacks reaching displayed target power / graded attacks","context"],
 ["openingCurve","Roger opening curve","Keeps with ramp and payoff or redraws of five expensive cards / such graded opening hands","context"],
 ["search","Search hit taken","Successful keeps / search resolutions with an eligible hit","context"],
 ["rush","Rush pressure used","Fresh reachable attacks taken / those attacks plus turns ended while one remained","context"],
 ["finish","Modeled lethal converted","Finishing Leader attacks / graded attack-or-end decisions with a modeled forced win","replay"],
 ["readyDon","DON!! on an available attacker","Attachments to ready legal attackers / graded attachments without printed DON!! effect","context"],
 ["cost","Event prerequisites available","Condition and resource checks met / graded Scrap and Divine Departure plays","context"],
 ["reserve","Counter Event reserve","Reserve preserved / graded low-Life decisions to retain or spend final DON!! backing Scrap","context"],
 ["ramp","Optional ramp taken","Free one-DON!! gains taken / eligible offers","context"],
 ["leader","Roger ten-DON!! sequencing","Ramp before Leader swing / graded nine-DON!! swing-or-ramp decisions","replay"],
 ["newgate","Newgate before Roger attacks","Newgate played first / graded swing-or-play windows","replay"],
 ["burst","Double Attack pressure","Leader targets / graded Roger attacks with Newgate and two or more opposing Life","context"],
 ["printedSetup","Named combo setup","Payoffs with enabler on field / graded named-combo payoff plays","context"],
 ["rampSetup","Oden and Buggy ramp setup","Plays with attached DON!! / graded Oden or Buggy plays with DON!! remaining in deck","replay"],
 ["counterplay","Pressure on opposing Newgate","Power-reaching attacks / attacks targeting rested opposing Newgate","context"],
 ["coverage","Decision coverage by game stage","Multi-choice decisions in turns 1â€“4, 5â€“8 and 9+ / all sampled multi-choice decisions","sampling"],
 ["replay","Replay agreement","Sampled games reproducing every command, actor and winner / sampled games","integrity"],
 ["brier","Position-value calibration","Mean squared error of predicted win probability on held-out decisions","learning"],
 ["kl","Policy change per decision","Mean held-out KL divergence of the updated policy relative to the frozen behavior policy","learning"],
 ["aliases","Indistinguishable decisive alternatives","Decisive branch pairs with identical encoded inputs / decisive pairs","engineering"]
];
assert.equal(rubric.length,30);
assert.equal(new Set(rubric.map(r=>r[0])).size,30);
const ids=new Set(rubric.map(r=>r[0]));

export function gradeChoice(v,action,state,profile,add){
  const battle=state.turn.battle;
  for(const item of inspectOpportunity(v,action,state,profile)){
    const key=["oden","buggy"].includes(item.id)?"rampSetup":item.id;
    if(ids.has(key))add(key,key==="overcounter"?1-item.quality:item.quality);
  }
  for(const c of reviewGeneralPlay(v,battle,action,profile)){
    if(c.category==="Single-card counter efficiency")add("efficient",c.met);
    if(c.category==="DON!! on a ready attacker")add("readyDon",c.met);
  }
  if(battle && v.battleStep==="COUNTER_STEP" && v.self.lifeCount===0 && battle.targetInstanceId===v.self.leader.instanceId &&
     battle.attackerPower>=battle.defenderPower && v.legalActions.some(({command:c})=>c.type==="USE_COUNTER" &&
     c.counterTargetInstanceId===battle.targetInstanceId && v.self.hand.find(h=>h.instanceId===c.cardInstanceId)?.counter>battle.attackerPower-battle.defenderPower)){
    add("rescue",action.type==="PASS");
  }
}
