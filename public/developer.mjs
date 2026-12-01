const el=id=>document.getElementById(id);
const json=async(url,options)=>{
  const res=await fetch(url,options),data=await res.json();
  if(!res.ok)throw Object.assign(Error(data.error||res.statusText),{status:res.status});
  return data;
};
let observerAvailable=false,decks=[],versions=[],pollTimer,activeId;
const stored=id=>localStorage.getItem(id);
el("seed").value="opai-"+Date.now().toString(36);
function seat(index){
  const box=document.createElement("fieldset"),title=document.createElement("legend");
  const buddy=el("format").value==="2v2";
  title.textContent=el("format").value!=="1v1"?["Team A · A1","Team B · B1","Team A · A2","Team B · B2"][index]:"Player "+(index+1);
  box.append(title);
  const field=(name,control)=>{const label=document.createElement("label");label.append(name+" ",control);box.append(label);return control;};
  const query=field("Find deck",document.createElement("input")),deck=field("Deck",document.createElement("select"));
  const ver=field("Controller version",document.createElement("select"));
  for(const v of buddy?["buddy-v1",...versions.filter(v=>v==="gpt-6.2-astra")]:versions)ver.add(new Option(v==="gpt-6.2-astra"?"Astra AI · 6.2 low (uses Codex)":v==="buddy-v1"?"Buddy Battle AI":"localopaienginev0 · "+v,v));
  const level=field("Search difficulty",document.createElement("select"));
  for(let n=0;n<=10;n++)level.add(new Option(n===0?"0 - Off":String(n),String(n)));
  level.setAttribute("aria-label","Search difficulty");level.value="5";
  const syncLevel=()=>{level.disabled=ver.value==="gpt-6.2-astra" || !reveal.checked || !order.checked || !life.checked;};
  const reveal=field("OPAI sees opposing hand",document.createElement("input"));reveal.type="checkbox";reveal.checked=true;
  const order=field("OPAI sees both draw piles in order",document.createElement("input"));order.type="checkbox";order.checked=true;
  const life=field("OPAI sees both Life piles",document.createElement("input"));life.type="checkbox";life.checked=true;
  const coach=field("Astra observer notes (uses Codex)",document.createElement("input"));
  coach.type="checkbox";coach.disabled=!observerAvailable;coach.onchange=labelStart;
  for(const checkbox of [reveal,order,life])checkbox.onchange=syncLevel;
  ver.onchange=()=>{const local=ver.value!=="gpt-6.2-astra";coach.disabled=!local || !observerAvailable;if(!local)coach.checked=false;life.disabled=order.disabled=reveal.disabled=!local||buddy;life.checked=order.checked=reveal.checked=local&&!buddy;syncLevel();labelStart();};
  const refresh=()=>{
    deck.replaceChildren();
    for(const [i,d] of decks.entries()){
      if(buddy !== (d.folder==="Buddy Battle"))continue;
      if((d.name+" "+d.folder+" "+d.leader).toLowerCase().includes(query.value.toLowerCase()))deck.add(new Option(d.name+" · "+d.folder,String(i)));
      if(deck.length===100)break;
    }
  };
  query.oninput=refresh;refresh();deck.selectedIndex=Math.min(index,deck.length-1);
  if(buddy){for(const checkbox of [reveal,order,life]){checkbox.checked=false;checkbox.disabled=true;}level.disabled=true;}
  box.config=()=>{const d=decks[deck.value];if(!d)throw Error("Choose a deck for "+title.textContent);return {name:d.name,text:d.text,version:ver.value,...(!level.disabled?{searchDifficulty:Number(level.value)}:{}),...(coach.checked?{observer:"gpt-6.2-astra"}:{}),openHand:!reveal.disabled && reveal.checked,deckOrder:!order.disabled && order.checked,knownLife:!life.disabled && life.checked};};
  return box;
}
function labelStart(){
  const paid=[...el("seats").children].some(box=>box.querySelectorAll("select")[1].value==="gpt-6.2-astra");
  const coached=[...el("seats").children].some(box=>box.querySelectorAll("input[type=checkbox]")[3]?.checked);
  el("start").textContent=paid || coached?"Run batch using Astra AI":"Run local simulations";
}
function seats(){
  const team=el("format").value!=="1v1";el("identical-order").disabled=team;if(team)el("identical-order").checked=false;el("first").disabled=team;if(team)el("first").value="coin";
  el("seats").replaceChildren(...Array.from({length:team?4:2},(_,i)=>seat(i)));labelStart();
}
function setupRogerMirror(){
  el("format").value="1v1";seats();el("first").value="alternate";
  el("rounds").value="10";el("identical-order").checked=true;
  for(const [i,box] of [...el("seats").children].entries()){
    const [deck,version]=box.querySelectorAll("select");
    const query=box.querySelector("input");
    query.value="Gol D. Roger";query.oninput();
    const index=decks.findIndex(d=>d.leader==="OP13-003" && d.name==="Gol D. Roger");
    deck.value=String(index);version.value=i===0?"Opai20261130v6.19":"Opai20261130v6.8";version.onchange();
  }
}
function render(run){
  activeId=run.id;
  const n=run.results.length;
  el("stop").disabled=run.status!=="running";
  el("configuration").textContent=run.config.format+" · seed "+run.config.seed+" · "+run.config.seats.map((s,i)=>(run.config.format==="1v1"?["p1","p2"]:["A1","B1","A2","B2"])[i]+" "+s.name+" ("+s.version+(s.openHand?", open hand":"")+(s.deckOrder?", deck order":"")+(s.knownLife?", Life":"")+")").join(" / ");
  el("summary").href="/api/developer/runs/"+run.id;el("summary").hidden=false;
  el("status").textContent=run.status+" · "+n+" / "+run.config.rounds+" rounds"+(run.error?" · "+run.error:"");
  el("totals").textContent=n?Object.entries(run.wins).map(([p,w])=>p+" "+w+(p==="Draw"?" draws":" wins")+" ("+Math.round(100*w/n)+"%)").join(" · ")+" · "+run.moves+" actions":"Waiting for the first result.";
  const link=el("download");link.href="/api/developer/runs/"+run.id+"/actions";link.hidden=!n && run.status==="running";
  el("results").replaceChildren(...run.results.map(r=>{
    const tr=document.createElement("tr");
    for(const v of [r.round,r.winner+(r.score?" ("+r.score.A+"–"+r.score.B+")":""),r.tables.map(t=>t.first).join(" / "),
      r.tables.map(t=>t.board.map(b=>b.life).join("–")).join(" / "),r.tables.map(t=>t.turns).join(" / "),r.moves]){
      const td=document.createElement("td");td.textContent=v;tr.append(td);
    }return tr;
  }));
}
async function poll(id){
  try{
    const run=await json("/api/developer/runs/"+id);render(run);
    const recent=await json("/api/developer/runs/"+id+"/recent");
    el("recent").replaceChildren(...recent.reverse().map(e=>{const item=document.createElement("li");item.textContent=
      "Round "+e.round+" · table "+e.table+" · turn "+e.turn+" · "+e.actor+" ("+e.version+") · "+e.summary+(e.reason?" — "+e.reason:"")+(e.strategyChecks?.length?" · "+e.strategyChecks.map(c=>c.category+" "+(c.met?"met":"review")).join(", "):"");return item;}));
    if(run.status==="running"){pollTimer=setTimeout(()=>poll(id),900);return;}
  }catch(e){el("status").textContent=e.message;}
  el("start").disabled=false;
}
el("batch").onsubmit=async e=>{
  e.preventDefault();el("start").disabled=true;clearTimeout(pollTimer);
  try{
    const cfg={identicalOrder:el("identical-order").checked,format:el("format").value,rounds:Number(el("rounds").value),seed:el("seed").value,first:el("first").value,
      seats:[...el("seats").children].map(box=>box.config())};
    if(cfg.format==="store"){cfg.format="2v2";cfg.ruleset="store";}
    const run=await json("/api/developer/runs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(cfg)});
    localStorage.setItem("opai-developer-last",run.id);
    const history=JSON.parse(stored("opai-developer-history")||"[]");
    history.unshift({id:run.id,label:run.started+" · "+cfg.format+" · "+cfg.seed});localStorage.setItem("opai-developer-history",JSON.stringify(history.slice(0,50)));
    showHistory();render(run);await poll(run.id);
  }catch(e){el("status").textContent=e.message;el("start").disabled=false;}
};
function showHistory(){
  el("history").replaceChildren(...JSON.parse(stored("opai-developer-history")||"[]").map(r=>new Option(r.label,r.id)));
}
el("history").onchange=()=>{clearTimeout(pollTimer);poll(el("history").value);};
el("stop").onclick=async()=>{try{await json("/api/developer/runs/"+activeId+"/stop",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});el("status").textContent="Stopping after the current decision…";}catch(e){el("status").textContent=e.message;}};
try{
  showHistory();
  const [opts,pre,archive,tournament,saved]=await Promise.all([json("/api/developer/options"),json("/preloaded-decks.json"),
    json("/archive-decks.json"),json("/tournament-decks.json"),json("/api/decks").catch(()=>[])]);
  decks=[...pre,...archive,...saved,...tournament,...await json("/buddy-decks.json")];observerAvailable=opts.observerAvailable;versions=opts.astraAvailable?[...opts.versions,"gpt-6.2-astra"]:opts.versions;seats();el("format").onchange=seats;
  el("rogerPreset").disabled=false;el("rogerPreset").onclick=setupRogerMirror;
  if(new URLSearchParams(location.search).get("preset")==="roger-mirror")setupRogerMirror();
  const last=stored("opai-developer-last");
  if(last)await poll(last);else{el("start").disabled=false;el("status").textContent="Ready.";}
 }catch(e){
  el("status").textContent=e.message;
  if(location.port==="4197" && e.status===404){
    const url=new URL("/developer.html",location.href);url.port="4198";
    el("runningHost").href=url.href;el("runningHost").hidden=false;
    el("status").textContent="Developer simulations are running on the separate developer server.";
  }
}
