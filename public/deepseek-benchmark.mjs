const el=id=>document.getElementById(id);
async function refresh(){
 try{
  const response=await fetch("deepseek-live.json",{cache:"no-store"});if(!response.ok)throw Error();
  const d=await response.json(),all=d.games,done=all.filter(g=>g.winner),opai=done.filter(g=>g.winner==="OPAI").length;
  el("score").textContent=d.state+" · "+done.length+"/"+d.gameCount+" complete · OPAI "+opai+" — DeepSeek "+(done.length-opai);
  el("progress").value=done.length;
  el("stats").textContent=d.checkpoint+" · "+d.providerDecisionsReturned+" provider responses · $"+d.billedUSD.toFixed(4)+" reported across "+d.billedReceipts+" receipts · Updated "+new Date(d.updated).toLocaleTimeString();
  const training=await fetch("deepseek-training.json",{cache:"no-store"}).catch(()=>null);
  if(training?.ok){const t=await training.json();el("teacher").textContent="Training · "+t.phase+(t.verifiedGames===undefined?"":" · "+t.verifiedGames+"/30 verified");}
  el("games").replaceChildren(...all.map(g=>{
   const tr=document.createElement("tr");
   for(const value of [g.match,g.deck,g.first??"—",g.revision?g.turn:"—",g.winner?g.winner+" won":g.revision?g.revision+" actions":"Queued"]){
    const td=document.createElement("td");td.textContent=value;tr.append(td);
   }
   const actions=document.createElement("td");
   if(g.revision||g.winner){const b=document.createElement("button");b.type="button";b.dataset.watchGame=String(g.match);b.textContent="Watch";actions.append(b);}
   tr.append(actions);return tr;
  }));
 }catch{el("stats").textContent="Waiting for the local benchmark feed.";}
}
await refresh();setInterval(refresh,5000);
