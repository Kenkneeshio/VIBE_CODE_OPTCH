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
/** Enumerate eligible assignments by slot before applying the candidate limit.
 * Overlapping pools share an instance once. countMin already accounts for slots
 * that cannot all be filled with distinct cards on the current board.
 */
export function* slotSelections(prompt){
  const slots=prompt.dualTargets.slots,used=new Set(),counts=[];
  const allowed=new Set(prompt.validTargets),seen=new Set();
  function* visit(index){
    if(index===slots.length){
      const fulfilled=counts.reduce((sum,n,i)=>sum+Math.min(n,slots[i].countMin),0);
      if(fulfilled<prompt.countMin || used.size>prompt.countMax)return;
      const group=[...used],key=JSON.stringify([...group].sort());
      if(!seen.has(key)){seen.add(key);yield group;}
      return;
    }
    const slot=slots[index],pool=[...new Set(slot.validIds)].filter(id=>allowed.has(id)&&!used.has(id));
    const remainingMin=slots.slice(index+1).reduce((sum,s)=>sum+s.countMin,0);
    const already=counts.reduce((sum,n,i)=>sum+Math.min(n,slots[i].countMin),0);
    const minimum=Math.max(0,prompt.countMin-already-remainingMin);
    const maximum=Math.min(slot.countMax,pool.length,prompt.countMax-used.size);
    for(let size=minimum;size<=maximum;size++){
      for(const group of subsets(pool,size)){
        counts.push(size);for(const id of group)used.add(id);
        yield* visit(index+1);
        for(const id of group)used.delete(id);counts.pop();
      }
    }
  }
  yield* visit(0);
}
