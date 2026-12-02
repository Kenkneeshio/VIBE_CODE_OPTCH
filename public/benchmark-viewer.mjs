const dialog=document.createElement("dialog");
dialog.className="opai-spectator";dialog.setAttribute("aria-labelledby","opai-spectator-title");
dialog.innerHTML='<header><div><small>OPAI · Live tables</small><h2 id="opai-spectator-title">Watch a match</h2></div><button type="button" data-close aria-label="Close spectator">Close</button></header><label>Table <select aria-label="Watch table"></select></label><p data-phase aria-live="polite"></p><div data-boards></div><h3>Recent moves</h3><ol data-actions></ol>';
document.body.append(dialog);
const find=s=>dialog.querySelector(s),pick=find("select"),series="deepseek-flash-30-20261201";
let selected=0,request=0,timer,lastFrame="";
function element(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
function player(seat,data,frame){
  const box=element("section"),owner=seat===frame.opponent?frame.opponentName:"OPAI";
  box.append(element("h3",owner+" · "+data.leader.name),element("p","Life "+data.life+" · Hand "+data.hand+" · Deck "+data.deck+" · Trash "+data.trash),
    element("p","DON!! "+data.activeDon+" active / "+data.restedDon+" rested"));
  const field=element("div",undefined,"opai-field");
  for(const c of [data.leader,...data.characters,...(data.stage?[data.stage]:[])]){
    const tile=element("div",undefined,"opai-unit"),img=element("img");img.alt="";img.loading="lazy";img.src="/thumbnails/"+encodeURIComponent(c.id)+".webp";
    img.addEventListener("error",()=>img.hidden=true,{once:true});
    tile.append(img,element("b",c.name),element("span",[c.power==null?null:c.power+" power",c.rested?"rested":"active",c.don?c.don+" DON!!":null].filter(Boolean).join(" · ")));
    field.append(tile);
  }
  box.append(field);return box;
}
async function json(path){const r=await fetch(path,{cache:"no-store"});if(!r.ok)throw Error();return r.json();}
async function refresh(){
  const seq=++request;
  try{
    const status=await json("/deepseek-live.json");
    if(seq!==request||!dialog.open)return;
    const available=status.games.filter(g=>g.revision||g.winner);
    if(!available.length){find("[data-phase]").textContent=status.state+" · Waiting for the first move.";return;}
    if(!available.some(g=>g.match===selected))selected=(available.find(g=>!g.winner)??available[0]).match;
    if(pick.options.length!==available.length||pick.dataset.completed!==String(available.filter(g=>g.winner).length)){
      pick.replaceChildren(...available.map(g=>new Option("Game "+g.match+" · "+g.deck+" · "+(g.winner?"Finished":"Live"),g.match)));
      pick.dataset.completed=String(available.filter(g=>g.winner).length);
    }
    pick.value=String(selected);
    const f=await json("/benchmark-tables/"+series+"/"+selected+".json");
    if(seq!==request||!dialog.open)return;
    const frameKey=f.game+"/"+f.revision;
    if(frameKey===lastFrame)return;lastFrame=frameKey;
    const owner=s=>s===f.opponent?f.opponentName:"OPAI";
    find("[data-phase]").textContent=f.winner?owner(f.winner)+" won · "+f.revision+" moves":
      "Turn "+f.turn+" · "+owner(f.turnPlayer)+"’s turn · "+[...new Set([f.phase,f.step].filter(Boolean))].join(" / ").replaceAll("_"," ")+" · "+owner(f.acting)+" to act · Move "+f.revision;
    find("[data-boards]").replaceChildren(...["p1","p2"].map(s=>player(s,f.players[s],f)));
    find("[data-actions]").replaceChildren(...f.log.slice().reverse().map(m=>element("li","#"+m.revision+" · "+owner(m.seat)+" · "+m.action)));
  }catch{lastFrame="";if(seq===request)find("[data-phase]").textContent="Waiting for the next public table update…";}
}
const watch=n=>{selected=Number(n)||0;if(!dialog.open)dialog.showModal();refresh();clearInterval(timer);timer=setInterval(refresh,2000);};
document.addEventListener("click",e=>{const b=e.target.closest("[data-watch-game]");if(b)watch(b.dataset.watchGame);});
find("[data-close]").onclick=()=>dialog.close();dialog.addEventListener("close",()=>{clearInterval(timer);request++;});
pick.onchange=()=>{selected=Number(pick.value);refresh();};
if(new URLSearchParams(location.search).has("watch"))watch(new URLSearchParams(location.search).get("watch"));
