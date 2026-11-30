// Values are expressed in roughly one card's worth of material. Terminal
// scores dominate every heuristic and are always from the root player's seat.
export function positionValue(state,actor,db){
  if(state.winner!=null)return state.winner===actor?10000:-10000;
  function value(p){
    const life=p.life.length;
    const handDefense=p.hand.reduce((sum,c)=>sum+(db.get(c.cardId)?.counter??0),0);
    let score=life*4+(life?3:0)+p.hand.length*1.5+Math.min(handDefense,12000)/3000;
    for(const c of p.characters.filter(Boolean)){
      const card=db.get(c.cardId);
      score+=1+Math.max(0,(card?.power??0)-3000)/1800;
      if(c.state==="ACTIVE")score+=0.4;
    }
    const deployed=p.donCostArea.length+[p.leader,...p.characters.filter(Boolean)].reduce((n,c)=>n+(c.attachedDon?.length??0),0);
    return score+deployed*0.75+p.donCostArea.filter(d=>d.state==="ACTIVE").length*0.15;
  }
  return value(state.players[actor])-value(state.players[1-actor]);
}

export function searchBudget(level){
  if(!Number.isInteger(level) || level<0 || level>10)throw Error("Search difficulty must be an integer from 0 to 10.");
  return {level,width:Math.ceil(level/2),depth:2*level};
}
export function searchChoices(options,expand,evaluate,continueLine,width=3,margin=1.5){
  const seen=new Set(),branches=[];
  for(const option of options){
    const key=JSON.stringify(option[0]);if(seen.has(key))continue;seen.add(key);
    const branch=expand(option[0]);
    if(!branch)continue;
    branches.push({option,branch,score:evaluate(branch)});
  }
  if(!branches.length)return;
  const baseline=branches[0],ordered=branches.slice().sort((a,b)=>b.score-a.score);
  const shortlist=[...new Set([baseline,...ordered.slice(0,width)])];
  for(const b of shortlist)b.score=continueLine(b.branch);
  const best=shortlist.reduce((a,b)=>b.score>a.score?b:a);
  const selected=best.score>=10000 || best.score>baseline.score+margin?best:baseline;
  return {option:selected.option,expanded:branches.length,continued:shortlist.length,score:selected.score,baseline:baseline.score};
}
