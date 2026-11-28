import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {donKey} from "../local-action-ranker.mjs";
const dir=".cache/astra-mirror-30",stats={};
const games=process.argv[2]?.split(",").map(Number) ?? Array.from({length:30},(_,i)=>i);
for(const i of games){
 const path=dir+"/"+i+".jsonl";if(!existsSync(path))continue;
 for(const line of readFileSync(path,"utf8").trim().split("\n").filter(Boolean)){
  const r=JSON.parse(line);if(!r.view)continue;
  const {view:v,command:c}=r;
  if(c.type!=="ATTACH_DON" && !(c.type==="DECLARE_ATTACK" && c.targetInstanceId===v.opponent.leader.instanceId))continue;
  const id=c.type==="ATTACH_DON"?c.targetInstanceId:c.attackerInstanceId;
  if(!v.legalActions.some(a=>a.command.type==="ATTACH_DON" && a.command.targetInstanceId===id) ||
    !v.legalActions.some(a=>a.command.type==="DECLARE_ATTACK" && a.command.attackerInstanceId===id && a.command.targetInstanceId===v.opponent.leader.instanceId))continue;
  const key=donKey(v,id);
  const bin=stats[key]??={attach:0,attack:0};bin[c.type==="ATTACH_DON"?"attach":"attack"]++;
 }
}
writeFileSync(dir+"/don-policy.json",JSON.stringify(stats,null,2));
console.log(stats);
