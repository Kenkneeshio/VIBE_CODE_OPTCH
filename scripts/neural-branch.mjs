import {createHash} from "node:crypto";
import {hydrate} from "../catalog-game.mjs";

// This teacher is used only offline. Each action is tested on exactly the same
// sampled worlds. Pin the acting hand, visible Life and anything previously
// arranged or identified by an action (e.g. a known deck-bottom card).
export function sampleWorld(snapshot,actor,seed){
  const world=structuredClone(snapshot);
  const known=new Set();
  for(const {command} of world.trace){
    for(const [key,value] of Object.entries(command??{})){
      if(!/InstanceId/.test(key))continue;
      for(const id of Array.isArray(value)?value:[value])known.add(id);
    }
  }
  let rng=createHash("sha256").update(String(seed)).digest().readUInt32LE(0);
  const random=n=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return Math.floor(rng*n/4294967296);};
  for(const [i,p] of world.state.players.entries()){
    const slots=[...p.deck,...p.life.filter(c=>c.face==="DOWN"),...(actor===("p"+(i+1))?[]:p.hand)].filter(c=>!known.has(c.instanceId));
    const identities=slots.map(c=>c.cardId).sort();
    for(let j=identities.length-1;j>0;j--){
      const k=random(j+1);
      [identities[j],identities[k]]=[identities[k],identities[j]];
    }
    slots.forEach((c,j)=>{c.cardId=identities[j];});
  }
  return world;
}

export function branchDecision(match,teacherIndex,studentIndex,{seed,samples=3,candidates=3,stepLimit=320}={}){
  const v=match.observe();
  const result={method:"matched-hidden-samples-terminal-rollout-v1",seed:String(seed),teacherIndex,chosen:teacherIndex,samples:0,comparisons:[]};
  if(v.prompt || v.phase!=="MAIN" || v.legalActions.length<2)return result;
  const hash=i=>createHash("sha256").update(String(seed)+"/candidate/"+i).digest().readUInt32LE(0);
  // Prefer distinct move types for exploration before a second target or slot.
  const ids=[...new Set([teacherIndex,studentIndex])];
  if(ids.some(i=>!Number.isInteger(i)||i<0||i>=v.legalActions.length))throw Error("Invalid branch index");
  const type=i=>v.legalActions[i].command.type;
  const others=v.legalActions.map((_,i)=>i).filter(i=>!ids.includes(i)).sort((a,b)=>hash(a)-hash(b));
  while(ids.length<candidates && others.length){
    let pos=others.findIndex(i=>!ids.some(x=>type(x)===type(i)));
    ids.push(others.splice(pos<0?0:pos,1)[0]);
  }
  const snapshot=match.snapshot();
  result.comparisons=ids.map(index=>({index,outcomes:[]}));
  for(let i=0;i<samples;i++){
    const world=sampleWorld(snapshot,v.activePlayer,String(seed)+"/world/"+i);
    for(const row of result.comparisons){
      const fork=hydrate(structuredClone(world));
      fork.command(v.revision,v.legalActions[row.index].command);
      let after=fork.observe(),steps=0;
      while(!after.winner && steps++<stepLimit)after=fork.bot(true,undefined,false,false,false,false,0);
      row.outcomes.push(after.winner?Number(after.winner===v.activePlayer):null);
    }
    result.samples++;
  }
  // Conservative promotion: require at least two net matched wins, only
  // complete comparisons, and never substitute an exact tie.
  const base=result.comparisons[0].outcomes;
  let bestGain=1;
  for(const row of result.comparisons.slice(1)){
    if(base.includes(null) || row.outcomes.includes(null))continue;
    const gain=row.outcomes.reduce((sum,x,i)=>sum+x-base[i],0);
    if(gain>bestGain){bestGain=gain;result.chosen=row.index;}
  }
  return result;
}
