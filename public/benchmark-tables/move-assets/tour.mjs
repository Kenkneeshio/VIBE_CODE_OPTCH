import {groups} from "./move-groups.mjs";
import {fieldCard} from "./card-status.mjs";
import {sampleCard,samples} from "./sample-card.mjs";
import {createMoveSound} from "./move-sound.mjs";
import {showMoveVisual} from "./move-visuals.mjs";
import {commandCue} from "./move-cues.mjs";

const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  return el;
};
const picture=(src,alt,cls)=>{
  const img=node("img",cls);img.src=src;img.alt=alt;return img;
};
const shot=(asset,title,caption)=>({asset,title,caption,ms:4700});
const chapters=[];
const chapter=(name,steps)=>chapters.push({name,steps});
const focusRequest=fetch("./tour/focus.json").then(r=>r.ok?r.json():{}).catch(()=>({}));
let replay;
try {
  const response=await fetch("./tour/replay.json");
  if(response.ok) replay=await response.json();
} catch {}
const focus=await focusRequest;
if(replay?.frames?.length) chapter("Karoo mirror",replay.frames.map((frame,i)=>({
  frame,title:"Karoo vs. Karoo",caption:"Recorded self-play · move "+(replay.start+i)+" · "+frame.text+".",
  cue:commandCue(frame.type,{actor:frame.actor,phase:frame.phase}).family,ms:2200
})));
chapter("Cards & decks",[
 shot("library","Find a card","Search the English card catalog by name, number, or color. Narrow the results by card type."),
 shot("inspect","Read the printing","Open a card to inspect its art, set number, power, counter, and rules text."),
 shot("decks","Choose a deck","Browse preloaded folders, including tournament lists. Search by leader, player, or location."),
 shot("generate","Generate a list","Pick a Leader and include alternate printings when generating a 50-card deck."),
 shot("export","Take it to the table","Edit quantities in OPPP format, copy or download the list, or open it at the catalog table."),
 shot("account","Save your collection","An email account keeps saved decks and folders together and lets you return to a saved match.")
]);
chapter("Match setup",[
 shot("practice","Start at the practice table","Learn a starter deck against the built-in AI, or watch an exhibition."),
 shot("manual","Pick a ruleset","Read the duel and team manuals before dealing. Buddy Battle puts four players on one shared field."),
 shot("buddysetup","Fill all four seats","Choose two teammates per side and a legal deck for each player. A duel uses two seats."),
 shot("controllers","Choose each controller","Assign a human, local OPAI, a supported model, or an external API to a seat. The programmed opponent has search levels from 0 to 10."),
 shot("layout","Fit the screen","Choose landscape, phone portrait, or square. Each shape supports windowed and full-screen play.")
]);
chapter("Opening & turns",[
 shot("rps","Ready, then throw","After everyone is ready, the captains lock their throws privately. A tie repeats. A coin flip is also available."),
 shot("mulligan","Choose play order and mulligan","The opening winner chooses first or second. Each player can keep their opening hand or redraw."),
 shot("buddyboard","Read the field","Locate the Leaders, Characters, Stage, Life, trash, deck, and DON!! cost area on the table."),
 shot("turn","Follow priority","The phase banner names the active phase. The vertical log records actions as play passes between seats."),
 shot("legal","Make a legal move","Choose a legal play, an attack target, a Blocker, a counter, or a triggered effect when the rules offer it."),
 shot("resume","Pause or come back","Pause an AI, advance one decision, or concede. The saved-move indicator lets you check where the game will resume.")
]);
chapter("Card status",[
 ...Object.entries(samples).map(([sample,s])=>({sample,title:{printed:"Printed cost and power",attached:"Attach two DON!!",opponent:"Resolve opposing effects"}[sample],caption:s.note,ms:4400})),
 {backs:true,title:"Recognize a face-down card",caption:"Main-deck and Life cards share a back. The DON!! deck and Leader each have their own.",ms:4100}
]);
for(const [name,items] of Object.entries(groups)) {
  chapter(name==="Match setup"?"Opening cues":name,Object.entries(items).map(([cue,label])=>({cue,items,title:label,caption:"Move library · "+name+". The table plays this cue when the corresponding action or result occurs.",ms:1500})));
}
chapter("Simulations & API",[
 shot("simulation","Run AI against AI","Deal a preload benchmark, choose actions yourself, or watch the two AI seats play."),
 shot("matrix","Review deck matchups","Compare the recorded before-and-after rates and team results for preloaded decks."),
 shot("batches","Configure a batch","Set rounds, seed, decks, controllers, first player, and optional identical order for mirror matches."),
 shot("rounds","Inspect decisions","Developer runs report winners, first player, Life, turns, and actions. Download results and the action log for API or MCP analysis.")
]);
chapter("Training & replays",[
 shot("workflow","Follow the training loop","Completed matches supply decision records. Training fits a candidate checkpoint and evaluates it against a reference."),
 shot("resources","Monitor the machine","The training room tracks CPU, GPU, memory, clocks, and storage alongside the current training stage."),
 shot("tournament","Follow a tournament","Select a training round and tournament to follow entrants through their rematches."),
 shot("leaderboards","Compare leaders, cards, and combos","The Top 10 tables rank eligible entries from recorded self-play."),
 shot("spectate","Watch a recorded deal","The match viewer can pause, step, scrub, or change playback speed. Live games can also open in the spectator panel."),
 shot("rubric","Score the decisions","The Roger rubric grades deck-specific decisions throughout the match, alongside the final result."),
 shot("benchmark","Review opponent benchmarks","The benchmark scoreboard separates recorded games against DeepSeek Flash and Astra."),
 shot("history","Compare checkpoints","Overlay performance metrics across model versions, including engine games and recorded benchmarks against Astra or DeepSeek.")
]);
const steps=chapters.flatMap((c,chapterIndex)=>c.steps.map(s=>({...s,chapterIndex})));
const sound=createMoveSound({muted:true,volume:.35});
let index=0,playing=false,timer,soundOn=false;
const buttons=[];
for(const [i,c] of chapters.entries()){
  const b=node("button","",c.name);
  b.onclick=()=>seek(steps.findIndex(s=>s.chapterIndex===i));
  $("chapters").append(b);buttons.push(b);
}
function replayBoard(f){
  const arena=node("div","arena");
  for(const seat of [1,0]){
    const side=f.sides[seat], row=node("div","row"), label=node("div","side");
    label.append(node("b","","Player #"+(seat+1)),node("span","",side.life+" Life · "+side.don+" DON!!"));
    row.append(label);
    for(const c of [side.leader,...side.board,side.stage].filter(Boolean)){
      const img=picture("/thumbnails/"+encodeURIComponent(c.code)+".webp",c.name,"unit");
      img.classList.toggle("rested",!!c.rested);
      img.classList.toggle("focus",c.id===f.source||c.id===f.target);
      row.append(img);
    }
    arena.append(row);
    if(seat===1)arena.append(node("div","combat","Turn "+f.turn+" · "+f.phase.replaceAll("_"," ")+" · Player #"+f.actor.slice(1)));
  }
  return arena;
}
function stage(s){
  const f=node("div","frame enter");
  if(s.asset){
    f.append(picture("./tour/"+s.asset+".webp",s.title+" in OP Sim Game","shot"));
    if(focus[s.asset]){
      const mark=node("span","focus-mark");
      mark.setAttribute("aria-hidden","true");
      ["left","top","width","height"].forEach((key,i)=>mark.style[key]=focus[s.asset][i]+"%");
      f.append(mark);
    }
  }
  else if(s.frame) f.append(replayBoard(s.frame));
  else if(s.sample){
    const wrap=node("div","sample");
    wrap.append(fieldCard({...sampleCard,...samples[s.sample]},"Character",{thumbnail:true}));f.append(wrap);
  } else if(s.backs){
    const wrap=node("div","card-backs");
    for(const [key,label] of [["regular","Main deck / Life"],["don","DON!!"],["leader","Leader"]]){
      const fig=node("figure");fig.append(picture("./backs/"+key+".webp",label+" back"),node("figcaption","",label));wrap.append(fig);
    }
    f.append(wrap);
  } else {
    const area=node("div","cue-scene"),wall=node("div","cue-wall"),host=node("div","move-cue-host");
    for(const id of Object.keys(s.items)){
      const glyph=node("span","move-cue-glyph");glyph.dataset.family=id;glyph.classList.toggle("selected",id===s.cue);wall.append(glyph);
    }
    area.append(wall,host);f.append(area);showMoveVisual({family:s.cue,label:s.title},{host});
  }
  return f;
}
function controls(){
  document.querySelector(".player").classList.toggle("paused",!playing);
  $("play").textContent=playing?"Pause":index===steps.length-1?"Replay tour":"Play tour";
  $("prev").disabled=index===0;$("next").disabled=index===steps.length-1;
}
function draw(){
  const s=steps[index];
  $("stage").replaceChildren(stage(s));$("title").textContent=s.title;
  $("chapter").textContent=chapters[s.chapterIndex].name+(s.asset?" · Screen capture":"");$("explain").textContent=s.caption;
  $("position").textContent=(index+1)+" / "+steps.length;$("scrub").value=index+1;
  $("scrub").setAttribute("aria-valuetext",(index+1)+". "+s.title);
  buttons.forEach((b,i)=>b.setAttribute("aria-current",String(s.chapterIndex===i)));
  if(s.cue && soundOn)sound.play(s.cue);
  controls();
}
function schedule(){
  clearTimeout(timer);
  if(playing)timer=setTimeout(()=>{
    if(index===steps.length-1){pause();return;}
    index++;draw();schedule();
  },steps[index].ms/Number($("speed").value));
}
function pause(){playing=false;clearTimeout(timer);controls();}
function seek(n){pause();index=Math.max(0,Math.min(n,steps.length-1));draw();}
function play(){if(index===steps.length-1)index=0;playing=true;draw();schedule();}
$("play").onclick=()=>playing?pause():play();
$("prev").onclick=()=>seek(index-1);$("next").onclick=()=>seek(index+1);
$("speed").onchange=schedule;$("scrub").max=steps.length;$("scrub").oninput=e=>seek(Number(e.target.value)-1);
$("sound").onclick=async()=>{
  if(soundOn){soundOn=false;sound.setMuted(true);}
  else {sound.setMuted(false);soundOn=await sound.unlock();if(soundOn)sound.play(steps[index].cue||"ready");}
  $("sound").textContent=soundOn?"Sound on":"Sound off";$("sound").setAttribute("aria-pressed",String(soundOn));
};
document.addEventListener("visibilitychange",()=>{if(document.hidden)pause();});
draw();
if(new URLSearchParams(location.search).has("play") && !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches)play();
