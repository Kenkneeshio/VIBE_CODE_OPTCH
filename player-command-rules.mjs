// Extra checks for composable player commands before the catalog engine resolves them.
export function checkPlayerCommand(state,seat,cmd){
  const p=state.players[seat],prompt=state.pendingPrompt?.options;
  if(cmd.type==="PLAY_CARD" && cmd.position!==undefined){
    if(cmd.position>=p.characters.length)throw Error("Choose a valid Character slot.");
    if(p.characters[cmd.position] && p.characters.some(c=>!c))throw Error("Use an empty slot before replacing a Character.");
  }
  if(prompt?.promptType==="ARRANGE_TOP_CARDS" && cmd.type==="ARRANGE_TOP_CARDS"){
    const either=prompt.restDestination?.toUpperCase()==="TOP_OR_BOTTOM";
    const fixed=prompt.restDestination?.toLowerCase();
    const destination=["top","bottom"].includes(fixed)?fixed:prompt.canSendToBottom?"bottom":"top";
    if(!either && cmd.destination!==destination)throw Error("That deck destination is unavailable.");
    if(cmd.keptCardInstanceIds?.length && cmd.keptCardInstanceId && cmd.keptCardInstanceIds[0]!==cmd.keptCardInstanceId)
      throw Error("Kept card selections disagree.");
  }
  if(prompt?.promptType==="SELECT_TARGET" && cmd.type==="SELECT_TARGET"){
    const ids=cmd.selectedInstanceIds;
    if(new Set(ids).size!==ids.length || ids.some(id=>!prompt.validTargets.includes(id)))
      throw Error("Choose distinct targets offered by this effect.");
  }
  if(prompt?.promptType==="REDISTRIBUTE_DON" && cmd.type==="REDISTRIBUTE_DON"){
    const seen=new Set(),field=[p.leader,...p.characters.filter(Boolean)];
    if(cmd.transfers.length>prompt.maxTransfers)throw Error("Too many DON!! transfers.");
    for(const t of cmd.transfers){
      const from=field.find(c=>c.instanceId===t.fromCardInstanceId);
      if(seen.has(t.donInstanceId) || !from?.attachedDon?.some(d=>d.instanceId===t.donInstanceId) ||
        !prompt.validSourceCardIds.includes(t.fromCardInstanceId) || !prompt.validTargetCardIds.includes(t.toCardInstanceId) ||
        t.toCardInstanceId===t.fromCardInstanceId)throw Error("Choose a different eligible recipient for each attached DON!!.");
      seen.add(t.donInstanceId);
    }
  }
}
