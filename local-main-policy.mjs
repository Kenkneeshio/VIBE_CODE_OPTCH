const types=["DECLARE_ATTACK","ATTACH_DON","PLAY_CARD","ADVANCE_PHASE"];
export function mainPosition(view){
  const legal=view.legalActions;
  const pool=types.filter(type=>legal.some(a=>a.command.type===type));
  if(pool.length<2 || view.prompt || view.battleStep)return;
  const {self,opponent}=view;
  const cards=[self.leader,...self.board];
  const ready=cards.filter(c=>legal.some(a=>a.command.attackerInstanceId===c.instanceId));
  const delta=ready.map(c=>(c.power-opponent.leader.power)/1000);
  const bands=(n,...limits)=>limits.filter(v=>n>=v).length;
  const hand=bands(self.hand.length,2,5,8);
  const don=bands(self.activeDon,1,2,4,7);
  const attacks=bands(ready.length,1,2,4);
  const hits=delta.filter(n=>n>=0).length;
  const best=delta.length?Math.max(-3,Math.min(3,Math.max(...delta))):"none";
  const board=self.board.length;
  const keys=["bias","pool/"+pool.join(","),"hand/"+hand,"don/"+don,"attacks/"+attacks,"hits/"+Math.min(3,hits),
    "board/"+board,"life/"+Math.min(3,opponent.lifeCount),"gap/"+best,"ownlife/"+Math.min(3,self.lifeCount),
    "curve/"+don+"/"+board,"attack/"+attacks+"/"+hits+"/"+don,"full/"+(board===5)+"/"+attacks,
    "leader/"+self.leader.cardNumber,"handBoard/"+hand+"/"+board];
  return {pool,keys};
}
export function mainScores(position,weights){
  return position.pool.map(type=>({type,score:position.keys.reduce((sum,k)=>sum+(weights[type+"|"+k]||0),0)})).sort((a,b)=>b.score-a.score);
}
export function chooseMain(view,planned,weights){
  if(!weights || !types.includes(planned.type))return;
  const pos=mainPosition(view);if(!pos)return;
  const scores=mainScores(pos,weights);
  const type=scores[0].type;
  if(type===planned.type || scores[0].score-scores[1].score<0.9)return;
  const options=view.legalActions.filter(a=>a.command.type===type);
  const own=[view.self.leader,...view.self.board];
  if(type==="ATTACH_DON"){
    const candidates=options.filter(a=>view.legalActions.some(x=>x.command.attackerInstanceId===a.command.targetInstanceId));
    const gap=a=>own.find(c=>c.instanceId===a.command.targetInstanceId).power-view.opponent.leader.power;
    return candidates.sort((a,b)=>Math.abs(gap(a))-Math.abs(gap(b)))[0];
  }
  if(type==="DECLARE_ATTACK")return options.find(a=>a.command.targetInstanceId===view.opponent.leader.instanceId &&
    own.find(c=>c.instanceId===a.command.attackerInstanceId).power>=view.opponent.leader.power);
  if(type==="PLAY_CARD")return options.filter(a=>a.command.position===undefined).sort((a,b)=>{
    const cost=x=>view.self.hand.find(c=>c.instanceId===x.command.cardInstanceId)?.cost || 0;
    return cost(b)-cost(a);
  })[0];
  return options[0];
}
