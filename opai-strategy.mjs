export function strategicMove(view, planned){
  if(view.prompt || view.battleStep)return;
  const {self,opponent,legalActions}=view;
  const find=(type,test)=>legalActions.find(a=>a.command.type===type && test(a.command));
  if(planned.type==="PLAY_CARD"){
    const card=self.hand.find(c=>c.instanceId===planned.cardInstanceId);
    const other=self.hand.find(c=>c.instanceId!==card?.instanceId && c.cardNumber===card?.cardNumber);
    if(card?.counter>=2000 && other && self.hand.filter(c=>c.counter>=2000).length===2 &&
       self.lifeCount<=1 && opponent.lifeCount>0){
      const alt=self.hand.find(c=>c.counter<2000 && c.cost<=card.cost && c.power>=card.power &&
        find("PLAY_CARD",cmd=>cmd.cardInstanceId===c.instanceId && cmd.position===undefined));
      if(alt)return {action:find("PLAY_CARD",cmd=>cmd.cardInstanceId===alt.instanceId && cmd.position===undefined),
        goal:"Keep the two +2,000 Counters available for defense while developing comparable power."};
    }
  }
  if(planned.type!=="DECLARE_ATTACK")return;
  const attacker=[self.leader,...self.board].find(c=>c.instanceId===planned.attackerInstanceId);
  if(opponent.lifeCount===0 && planned.targetInstanceId===opponent.leader.instanceId &&
     attacker.power>=opponent.leader.power && attacker.power<opponent.leader.power+2000 && self.activeDon>0){
    const action=find("ATTACH_DON",c=>c.targetInstanceId===attacker.instanceId);
    if(action)return {action,goal:"Raise the Counter requirement on a potentially winning Leader attack."};
  }
  if(opponent.lifeCount>=2 && planned.targetInstanceId===opponent.leader.instanceId){
    const blocker=opponent.board.find(c=>c.rested && /\[Blocker\]/i.test(c.effect || "") &&
      c.power<=attacker.power && c.power>=attacker.power-2000);
    const action=blocker && find("DECLARE_ATTACK",c=>c.attackerInstanceId===attacker.instanceId && c.targetInstanceId===blocker.instanceId);
    if(action)return {action,goal:"Force a Counter or remove the rested blocker before it refreshes."};
  }
}
