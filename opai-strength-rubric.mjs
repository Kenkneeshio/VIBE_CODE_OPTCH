const weights=[25,25,20,15,15],clamp=x=>Math.max(0,Math.min(1,x));
function metrics(state,i,cards){
  function side(p){
    const hand=p.hand.map(c=>cards[c.cardId]),board=p.characters.filter(Boolean).map(c=>cards[c.cardId]);
    const don=10-p.donDeck.length,active=p.donCostArea.filter(d=>d.state==="ACTIVE").length;
    const counter=hand.reduce((n,c)=>n+(c.counter??0),0)+3000*Math.min(active,hand.filter(c=>c.id==="OP13-075" || c.name?.startsWith("Guess We'll Have Another Scrap")).length);
    const blockers=board.filter((c,j)=>/\[Blocker\]/i.test(c.effect??"") && p.characters.filter(Boolean)[j].state==="ACTIVE").length;
    const pressure=board.reduce((n,c)=>n+Math.max(0,Math.min(2,(c.power-3000)/3000)),0)+Number(board.some(c=>c.name==="Edward.Newgate"));
    return [clamp((p.life.length+Math.min(2,counter/4000)+Math.min(1,blockers))/8),clamp(pressure/9),
      clamp(don/10),clamp((hand.length+Math.min(3,counter/3000))/12)];
  }
  const a=side(state.players[i]),b=side(state.players[1-i]);
  const tactical=state.winner==null?0.5:state.winner===i?1:0;
  return [...a.map((x,j)=>(1+x-b[j])/2),tactical];
}

export function judgeContinuation(b,actor,cards,policy){
    let next=b.observe(),checkpoints=[];
    for(let step=0;step<=18;step++){
      if(step===0 || step===8 || step===18)checkpoints.push(metrics(b.snapshot().state,actor,cards));
      if(step<18 && !next.winner)next=b.bot(true,policy,false,true,true,true,0);
    }
    const dims=weights.map((_,i)=>checkpoints.reduce((n,vals)=>n+vals[i],0)/checkpoints.length);
  return {dims,value:dims.reduce((n,x,j)=>n+x*weights[j],0)};
}
