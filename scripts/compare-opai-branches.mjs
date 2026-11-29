import {hydrate} from "../catalog-game.mjs";

// Offline counterfactuals may restore the complete board. Only report public
// resources and powers; never use these forks to give the live bot future draws.
export function compareBranches(snapshot, commands) {
  return commands.map(command => {
    const match = hydrate(structuredClone(snapshot));
    const before = match.observe();
    match.command(before.revision, command);
    const after = match.observe();
    const sameSeat = after.activePlayer === before.activePlayer;
    const actor = sameSeat ? after.self : after.opponent;
    const enemy = sameSeat ? after.opponent : after.self;
    const attacks = sameSeat ? after.legalActions.filter(a =>
      a.command.type === "DECLARE_ATTACK" && a.command.targetInstanceId === enemy.leader.instanceId
    ).map(a => {
      const id = a.command.attackerInstanceId;
      const unit = [actor.leader,...actor.board].find(c => c.instanceId === id);
      return {id, power:unit.power};
    }) : [];
    return {command, nextSeat:after.activePlayer, phase:after.phase, activeDon:actor.activeDon,
      leaderAttacksAvailableNow:attacks, liveAttacksNow:attacks.filter(a=>a.power>=enemy.leader.power).length};
  });
}
/** Diagnose one reviewed command independently of its place in a policy ranking. */
export function diagnoseBranch(snapshot,command,scoredCommands){
  const match=hydrate(structuredClone(snapshot));
  const generated=match.observe().legalActions.some(a=>sameCommand(a.command,command));
  try{match.command(snapshot.revision,command);}
  catch(error){return {status:"illegal",reason:error.message};}
  if(!generated)return {status:"legal-not-generated"};
  const index=scoredCommands.findIndex(c=>sameCommand(c,command));
  return index<0?{status:"pruned"}:{status:"scored",rank:index+1};
}

function sameCommand(a,b){
  const keys=new Set([...Object.keys(a),...Object.keys(b)]);
  return [...keys].every(k=>JSON.stringify(a[k])===JSON.stringify(b[k]));
}
/** Offline inspectable continuations. Advance only through explicitly selected
 * commands. Stop on a new hand card, an opponent decision, or an engine prompt.
 */
export function searchRecordedTurn(snapshot,{budget=48,depth=3}={}){
  if(!Number.isInteger(budget)||budget<1||!Number.isInteger(depth)||depth<1)throw Error("Positive search budget and depth required");
  const root=hydrate(structuredClone(snapshot)),initial=root.observe(),queue=[{snapshot,path:[]}],lines=[];
  let nodes=0;
  while(queue.length && nodes<budget){
    const current=queue.shift(),parent=hydrate(structuredClone(current.snapshot)),before=parent.observe();
    for(const option of before.legalActions){
      if(nodes===budget)break;
      const fork=hydrate(structuredClone(current.snapshot));
      fork.command(before.revision,option.command);
      nodes++;
      const after=fork.observe(),own=after.activePlayer===initial.activePlayer?after.self:after.opponent;
      const path=[...current.path,option.command];
      const win=after.winner===initial.activePlayer;
      const attack=option.command.type==="DECLARE_ATTACK";
      const battle=fork.snapshot().state.turn.battle;
      const payoff=attack && battle?battle.attackerPower-battle.defenderPower:null;
      const newHand=after.activePlayer===initial.activePlayer && own.hand.some(c=>!before.self.hand.some(old=>old.instanceId===c.instanceId));
      lines.push({path,win,attackMargin:payoff,activeDon:own.activeDon,phase:after.phase});
      if(!after.winner && !newHand && !attack && !after.prompt && after.activePlayer===initial.activePlayer &&
        after.turn===initial.turn && path.length<depth)queue.push({snapshot:fork.snapshot(),path});
    }
  }
  lines.sort((a,b)=>Number(b.win)-Number(a.win) || Number(b.attackMargin!==null)-Number(a.attackMargin!==null) ||
    (b.attackMargin??0)-(a.attackMargin??0) || b.activeDon-a.activeDon || a.path.length-b.path.length);
  return {nodes,lines};
}
