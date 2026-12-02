const hands=["rock","paper","scissors"];
export function resultText(round) {
  const throws=Object.entries(round.throws).map(([seat,hand])=>seat+" chose "+hand);
  return throws.join(" · ")+" · "+(round.winner?round.winner+" wins":"Tie");
}
export function renderThrows(host,rps,leaders,controller,submit) {
  host.replaceChildren();
  const last=rps.history.at(-1);
  if(last){
    const result=document.createElement("p");
    result.textContent="Round "+last.round+" · "+resultText(last);
    host.append(result);
  }
  for(const seat of rps.captains) {
    const row=document.createElement("section"), title=document.createElement("strong");
    const locked=rps.locked.includes(seat);
    title.textContent=seat+" · "+leaders[seat]+" · "+(locked?"Throw locked":controller(seat)==="human"?"Choose your throw":"Waiting for controller");
    row.append(title);
    if(!locked && controller(seat)==="human"){
      for(const hand of hands){
        const button=document.createElement("button");
        button.type="button";
        button.textContent=hand[0].toUpperCase()+hand.slice(1);
        button.setAttribute("aria-label",seat+" "+hand);
        button.onclick=()=>submit(seat,hand);
        row.append(button);
      }
    }
    host.append(row);
  }
}
