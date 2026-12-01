import {createReadStream} from "node:fs";
import {writeFile} from "node:fs/promises";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";

// Positions in the two released, versioned encoders. Do not guess at an unknown width.
const types=["ACTIVATE_EFFECT","ADVANCE_PHASE","ARRANGE_TOP_CARDS","ATTACH_DON","DECLARE_ATTACK","DECLARE_BLOCKER",
  "PASS","PLAY_CARD","PLAYER_CHOICE","REDISTRIBUTE_DON","REVEAL_TRIGGER","SELECT_TARGET","USE_COUNTER","USE_COUNTER_EVENT"];
export function summarizeRow(row){
  const features=row.features;
  const v1=features[0].length===103,v2=features[0].length===200;
  if(!v1 && !v2)throw Error("Unsupported feature width "+features[0].length);
  const start=v1?31:94;
  const type=x=>types[x.slice(start,start+types.length).indexOf(1)]??"OTHER";
  const reachable=x=>type(x)==="DECLARE_ATTACK" && (v1?x[46]>=x[66]:x[157]===1);
  const target=x=>Boolean(x[v1?85:161]);
  const alreadyMisses=x=>v1?x[16]<x[17]:Boolean(x[162]);
  const enough=x=>v1?(x[47]*2000>(x[16]-x[17])*10000+.00001):Boolean(x[160]);
  const played=features[row.played],teacher=features[row.teacherChosen];
  const turn=Math.round(played[0]*20);
  const sameSlice=(start,end)=>played.slice(start,end).every((value,i)=>value===teacher[start+i]);
  const sameSource=v1?sameSlice(45,65):sameSlice(108,123);
  const sameTarget=v1?sameSlice(65,85):sameSlice(123,138);
  const subtypes=[];
  if(row.played!==row.teacherChosen && type(played)===type(teacher)){
    if(!sameSource)subtypes.push("different source card");
    if(!sameTarget)subtypes.push("different target card");
    if(type(played)==="ATTACH_DON" && played[v1?86:155]!==teacher[v1?86:155])subtypes.push("different DON!! amount");
    if(!subtypes.length)subtypes.push("other option or same card identity");
  }
  const lethal=played[2]===0 && played[v1?18:81]===1 && !alreadyMisses(played);
  const declinedLethal=type(played)==="PASS" && row.phase==="COUNTER_STEP" && lethal && features.some(x=>type(x)==="USE_COUNTER"&&target(x)&&enough(x));
  return {turn,subtypes,declinedLethal,stage:turn<=4?"opening (turns 1-4)":turn<=8?"middle (5-8)":"late (9+)",
    played:type(played),teacher:type(teacher),different:row.played!==row.teacherChosen,
    indistinguishable:row.played!==row.teacherChosen && played.every((x,i)=>x===teacher[i]),
    reachable:features.some(reachable),passesWithAttack:type(played)==="ADVANCE_PHASE" && features.some(reachable),
    teacherAlsoEnds:type(teacher)==="ADVANCE_PHASE",symbol:type(played)==="USE_COUNTER",
    wrongTarget:!target(played),alreadyMisses:alreadyMisses(played),
    shortWithAlternative:!enough(played) && features.some(x=>type(x)==="USE_COUNTER"&&target(x)&&enough(x))};
}
export async function diagnose(file){
  const games=new Set(),stages={},actions={},pairs={},phase={},subtypes={};
  const report={games:0,decisions:0,disagreed:0,equalFeatureDisagreements:0,reachableAttackWindows:0,endedWithAttack:0,
    endedWhereTeacherContinues:0,passedLethalWithSingleSavingCounter:0,symbolCounterActions:0,countersOnOtherTargets:0,countersOnAlreadyMissingAttacks:0,
    insufficientSymbolWithSingleSavingAlternative:0,stages,byStudentAction:actions,byPhase:phase,sameActionDetail:subtypes};
  const count=(table,key,diff)=>{const v=table[key]??={decisions:0,disagreements:0};v.decisions++;v.disagreements+=Number(diff);};
  for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
    if(!line.trim())continue;
    const row=JSON.parse(line);if(row.source!=="dagger")throw Error("Diagnostics require on-policy correction rows");
    const r=summarizeRow(row);games.add(row.group);report.decisions++;report.disagreed+=Number(r.different);
    report.equalFeatureDisagreements+=Number(r.indistinguishable);
    for(const [table,key] of [[stages,r.stage],[actions,r.played],[phase,row.phase]])count(table,key,r.different);
    for(const detail of r.subtypes){const key=r.played+" / "+detail;subtypes[key]=(subtypes[key]??0)+1;}
    if(r.different){const key=r.played+" → "+r.teacher;pairs[key]=(pairs[key]??0)+1;}
    report.passedLethalWithSingleSavingCounter+=Number(r.declinedLethal);
    report.reachableAttackWindows+=Number(r.reachable);
    report.endedWithAttack+=Number(r.passesWithAttack);
    report.endedWhereTeacherContinues+=Number(r.passesWithAttack&&!r.teacherAlsoEnds);
    if(r.symbol){
      report.symbolCounterActions++;report.countersOnOtherTargets+=Number(r.wrongTarget);
      report.countersOnAlreadyMissingAttacks+=Number(r.alreadyMisses);
      report.insufficientSymbolWithSingleSavingAlternative+=Number(r.shortWithAlternative);
    }
  }
  report.games=games.size;
  report.commonDisagreements=Object.fromEntries(Object.entries(pairs).sort((a,b)=>b[1]-a[1]));
  return report;
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const report=await diagnose(process.argv[2]);
  const json=JSON.stringify(report,null,2)+"\n";
  if(process.argv[3])await writeFile(process.argv[3],json);else process.stdout.write(json);
}
