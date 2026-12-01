const el=id=>document.getElementById(id);
async function refresh(){
  try{
    const response=await fetch("/training-live.json",{cache:"no-store"});
    if(!response.ok)throw Error();
    const s=await response.json(),rows=s.rounds;
    const elapsed=Math.max(0,Math.min(s.trainingSeconds,(s.trainingStopped??s.updated)-s.started));
    el("clock").max=s.trainingSeconds;el("clock").value=elapsed;
    const verb={collect:"Playing new deals",audit:"Replaying sampled deals",fit:"Fitting neural weights",finished:"Finished"};
    el("phase").textContent=(verb[s.phase]??"Evaluating a checkpoint")+" · "+(elapsed/60).toFixed(1)+" minutes · "+s.folder;
    el("summary").textContent=s.games.toLocaleString()+" self-play games · "+s.decisions.toLocaleString()+" decisions · "+s.distinctDecks.toLocaleString()+" / "+s.poolSize.toLocaleString()+" distinct lists trained. Starting policy won "+(s.initialDevWins??"…")+"/96 on development deals.";
    el("history").replaceChildren(...rows.slice().reverse().map(r=>{
      const tr=document.createElement("tr");
      for(const v of [r.round,r.games,r.decisions.toLocaleString(),r.epoch,r.devWins??"—"]){
        const td=document.createElement("td");td.textContent=v;tr.append(td);
      }return tr;
    }));
    el("result").textContent=s.phase==="finished"?"Independent test against the engine · Starting policy "+s.referenceWins+"/"+s.holdoutGames+" · Selected candidate "+s.candidateWins+"/"+s.holdoutGames:"Each round learns from both seats. Fresh paired deals decide how well the candidate plays against the engine.";
  }catch{el("phase").textContent="Waiting for the trainer to publish its next update.";}
}
refresh();setInterval(refresh,10000);
