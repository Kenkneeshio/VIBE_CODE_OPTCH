import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
const load=p=>JSON.parse(readFileSync(p)),cards=load("data/cards.json");
const files=process.argv.slice(2),profiles={},examples=[];
function profile(id){
 const c=cards[id];if(!c)throw Error("Unknown card "+id);
 const effect=c.effect||"",trigger=c.trigger||"";
 return profiles[id]??={name:c.name,kind:c.kind,traits:c.traits,printedCounter:c.counter||0,
   roles:[...new Set([...(effect.matchAll(/\[(Blocker|Rush|Double Attack|On K\.O\.|On Play|When Attacking|Activate: Main)\]/gi)).map(m=>m[1]),...(trigger?["Trigger"]:[])])],
   goals:[],astraDirectChoices:0};
}
for(const folder of files){
 const schedule=load(folder+"/schedule.json");
 for(const d of schedule.decks)for(const m of d.text.matchAll(/\d+x([A-Z]+\d+-\d+)/g))profile(m[1]);
 const rows=gunzipSync(readFileSync(folder+"/decisions.jsonl.gz")).toString().trim().split("\n").map(JSON.parse);
 for(const r of rows.filter(x=>x.source===schedule.model)){
  const cmd=r.command,v=r.view;
  examples.push({series:folder.split("/").at(-1),match:r.match,revision:r.revision,leader:v.self.leader.cardNumber,reason:r.reason});
  const id=cmd.cardInstanceId||cmd.attackerInstanceId||cmd.blockerInstanceId||(cmd.type==="ATTACH_DON"?cmd.targetInstanceId:null);
  const c=id && [v.self.leader,...v.self.hand,...v.self.board,v.self.stage,...v.self.trash].find(c=>c?.instanceId===id);
  if(c)profile(c.cardNumber).astraDirectChoices++;
 }
}
const goals=[
 ["vivi-koza","EB03-001",["OP18-006"],"Play Koza as a Rush attacker when Vivi is present; retain spare +2000 Counter if a different attacker does the job."],
 ["yamato-double","OP06-022",[],"Attack Life with Double Attack while two damage matters. Once the opposing Leader has three or fewer Life, use rested DON!! on a Character."],
 ["hancock-ko","OP14-041",["OP14-107"],"Leave one DON!! on Hancock so a qualifying Amazon Lily or Kuja K.O. can remove enemy Life. Consider the penalty before attacking into that effect."],
 ["water-seven-restand","OP18-022",["OP18-036","OP18-118"],"Attach three DON!! before the first Leader attack to unlock its restand. End-of-turn ready effects can compensate for skipping the next Refresh."],
 ["sanji-events","OP12-041",["EB05-023"],"Activate a qualifying Straw Hat Event through Sanji. Play Osome with two expendable Events to convert them to three draws."],
 ["bounce-restand","ST12-001",[],"Attack with a qualifying Character first, then attack with the Leader carrying one DON!! so the returned Character can pay for another attack."],
 ["sunny-restand","OP18-021",["OP18-075"],"Use Thousand Sunny after an eligible Straw Hat attacks. Keep spare Stages as +3000 Counters."],
 ["cp-life","OP18-079",["OP18-099","OP18-103","OP18-113"],"Set up CP Life triggers with Kaku; use Lucci to trash Life. Avoid giving opposing Jabra a profitable K.O."],
 ["nami-defense","OP11-041",[],"Attach one DON!! before passing to unlock Nami's once-per-turn defensive power boost."],
 ["egghead-engine","OP07-097",["OP07-111","OP07-101"],"Use the Leader with a qualifying Egghead in hand to establish a body or face-up Life. Lilith searches the next Egghead and Shaka can block."],
 ["borsalino-heal",null,["EB04-058"],"Play Borsalino at two or fewer Life to gain Life and a Blocker."],
 ["pudding-trigger",null,["OP17-109"],"Keep a low-opportunity-cost Trigger in hand to pay Pudding's draw-three cost."]
].map(([id,leader,partners,objective])=>({id,leader,partners,objective}));
// These thresholds come from the named cards' printed effects; the simulator owns legality.
const parameters={
 "water-seven-restand":{attachedDon:3,window:"beforeLeaderAttack"},
 "hancock-ko":{attachedDon:1,minPrintedPower:5000,eligibleTraits:["Amazon Lily","Kuja Pirates"]},
 "nami-defense":{attachedDon:1,window:"beforeEndingTurn"},
 "bounce-restand":{attachedDon:1,returnMinCost:2,readyMaxPower:7000},
 "sunny-restand":{returnDon:2,readyMaxPower:7000,readyTrait:"Straw Hat Crew"},
 "yamato-double":{maxEnemyLife:3,requiresRestedDon:true},
 "sanji-events":{freeEventMaxCost:3,eventTrait:"Straw Hat Crew",osomeEventCost:2},
 "egghead-engine":{eligibleTrait:"Egghead",maxCost:5},
 "borsalino-heal":{maxOwnLife:2},
 "pudding-trigger":{discardRole:"Trigger"}
};
for(const g of goals)g.parameters=parameters[g.id] || {};
const patterns={
 "vivi-koza":/Koza.*(?:Rush|counter)|Rush.*Koza/i,"yamato-double":/double attack/i,"hancock-ko":/(?:Kuja|Amazon Lily).*(?:K.O|Life)|Hancock.*(?:K.O|DON!!)/i,
 "water-seven-restand":/restand|second (?:leader )?attack|attack twice/i,"sanji-events":/Osome|Straw Hat.*event/i,
 "bounce-restand":/restand|return.*hand.*attack/i,"sunny-restand":/Sunny|Stage.*counter/i,
 "cp-life":/Kaku|Jabra|Lucci/i,"nami-defense":/Nami.*(?:2000|defens|DON!!)/i,"egghead-engine":/Lilith|Shaka/i,
 "borsalino-heal":/Borsalino.*(?:life|heal)|(?:life|heal).*Borsalino/i,"pudding-trigger":/Pudding.*(?:draw|trigger)/i
};
for(const g of goals){
 const relevant=examples.filter(e=>(!g.leader || e.leader===g.leader) && patterns[g.id].test(e.reason));
 g.relatedReasonCount=relevant.length;
 g.examples=relevant.slice(0,3);
}
for(const g of goals)for(const id of [g.leader,...g.partners].filter(Boolean))profile(id).goals.push(g.id);
writeFileSync("data/opai-card-strategy.json",JSON.stringify({sources:files,goals,cards:profiles},null,2)+"\n");
console.log(Object.keys(profiles).length,"cards",goals.length,"goals");
