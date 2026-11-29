/** Enumerate unique subsets lazily; callers decide how many candidates to display. */
export function* subsets(ids, count, offset=0, prefix=[]) {
  if(count===0){yield [...prefix];return;}
  for(let i=offset;i<=ids.length-count;i++){
    prefix.push(ids[i]);
    yield* subsets(ids,count-1,i+1,prefix);
    prefix.pop();
  }
}

export function expandTargets(prompt, original, limit=256, validateComplex=false){
  // Slot-restricted and aggregate-cost prompts require their own assignment solver.
  if(!validateComplex && (prompt.dualTargets || prompt.aggregateConstraint || prompt.uniquenessConstraint || prompt.namedDistribution))return original;
  const ids=[...new Set(prompt.validTargets)];
  const result=original.slice();
  const seen=new Set(result.map(group=>JSON.stringify(group)));
  for(let n=Math.max(2,prompt.countMin);n<=Math.min(ids.length,prompt.countMax);n++){
    for(const group of subsets(ids,n)){
      if(result.length>=limit)return result;
      const key=JSON.stringify(group);
      if(!seen.has(key)){seen.add(key);result.push(group);}
    }
  }
  return result;
}
