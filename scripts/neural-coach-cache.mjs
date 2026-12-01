// Import a completed review locally. The cache stores one atomic record per question and teacher.
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {existsSync,linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {encodeDecision,encoderVersion} from "../neural-features.mjs";

const [queueFile,answersFile]=process.argv.slice(2);
const read=path=>JSON.parse(readFileSync(path));
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const queue=read(queueFile), answers=read(answersFile);
assert.equal(queue.encoderVersion,encoderVersion);
assert.equal(answers.teacher,"gpt-6.2-astra");
assert.equal(answers.effort,"low");
assert(Array.isArray(answers.reviews)&&answers.reviews.length>0);
const dir="runtime/training/coach-cache";
const records=answers.reviews.map(({key,best,runnerUp,reason})=>{
  const p=queue.shortlist.find(item=>item.key===key);
  assert(p && hash(p.question)===key);
  assert(Number.isInteger(best)&&Number.isInteger(runnerUp)&&best!==runnerUp);
  assert(p.question.choices[best]&&p.question.choices[runnerUp]);
  assert(Array.isArray(p.features)&&p.features.length===p.question.choices.length);
  const q=p.question;
  assert(["p1","p2"].includes(q.turnPlayer));
  const expected=encodeDecision({...q,activePlayer:q.seat,
    legalActions:q.choices.map(a=>({summary:a.label,command:a.command}))},q.battle,encoderVersion);
  assert.deepEqual(p.features,expected,"Encoded training menu disagrees with reviewed question");
  assert(typeof reason==="string"&&reason.trim().length>0&&reason.length<=650);
  return {key,teacher:answers.teacher,effort:answers.effort,encoderVersion,group:p.group,revision:p.ply,
    choice:best,runnerUp,reason,features:p.features,datasetSha:p.datasetSha,sourceModel:queue.modelSha};
});
assert.equal(new Set(records.map(r=>r.key)).size,records.length);
mkdirSync(dir,{recursive:true});
let added=0;
for(const r of records){
  const path=join(dir,hash([r.key,r.teacher,r.effort])+".json");
  if(existsSync(path)){
    assert.deepEqual(read(path),r,"Conflicting review for an existing question");
    continue;
  }
  const tmp=path+"."+randomUUID()+".tmp";
  writeFileSync(tmp,JSON.stringify(r),{flag:"wx"});
  try{linkSync(tmp,path);added++;}finally{unlinkSync(tmp);}
}
console.log(JSON.stringify({added,existing:records.length-added,paidCalls:0}));
