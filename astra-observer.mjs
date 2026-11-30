export const observerModel="gpt-6.2-astra";
export async function reviewDecisions(positions,ask){
  const payload=positions.map(({view,played,battle})=>({
    revision:view.revision,turn:view.turn,seat:view.activePlayer,phase:view.phase,battle,played,
    self:view.self,opponent:view.opponent,prompt:view.prompt,
    choices:view.legalActions.map(a=>[a.summary,a.command])
  }));
  const prompt="Observe OPAI in these One Piece TCG positions. The played index is OPAI's committed choice. For each position recommend the best offered index (same if you agree) and write one concise, concrete coaching note about the tactic or trade-off. Do not use tools. Return only a JSON array of objects {revision,index,note}, one per position. "+JSON.stringify(payload);
  const raw=await ask(prompt),rows=JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g,""));
  if(!Array.isArray(rows)||rows.length!==positions.length)throw Error("Incomplete Astra observer notes.");
  return positions.map(({view,played})=>{
    const row=rows.find(r=>r.revision===view.revision);
    if(!row||!Number.isInteger(row.index)||!view.legalActions[row.index]||typeof row.note!=="string"||!row.note.trim())throw Error("Invalid Astra observer note.");
    return {observer:observerModel,revision:view.revision,seat:view.activePlayer,played,recommended:row.index,
      suggestion:view.legalActions[row.index].summary,note:row.note.trim().slice(0,650)};
  });
}

// The engine can commit a custom ordering of searched cards beyond the menu presets.
export function observedPosition(view,command,summary,battle){
  let played=view.legalActions.findIndex(a=>JSON.stringify(a.command)===JSON.stringify(command));
  if(played<0){
    played=view.legalActions.length;
    view={...view,legalActions:[...view.legalActions,{command,summary:summary || command.type}]};
  }
  return {view,played,battle};
}
