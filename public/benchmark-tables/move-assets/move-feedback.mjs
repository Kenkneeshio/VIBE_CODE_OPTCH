import { createMoveSound } from "./move-sound.mjs";
import { clearMoveVisual, showMoveVisual } from "./move-visuals.mjs";

const key = "op-sim-move-audio";
function preferences() {
  try { return JSON.parse(localStorage.getItem(key)) || {}; }
  catch { return {}; }
}
const sound = createMoveSound(preferences());
const controls = new Set();
let unlocked = false;
function updateControls() {
  for (const {button,volume} of controls) {
    if (button) {
      button.textContent = sound.muted ? "Sound off" : unlocked ? "Sound on" : "Enable sound";
      button.setAttribute("aria-pressed", String(!sound.muted && unlocked));
    }
    if (volume) volume.value = String(Math.round(100 * sound.volume));
  }
}
function save() {
  try { localStorage.setItem(key,JSON.stringify({muted:sound.muted,volume:sound.volume})); } catch {}
  updateControls();
}
async function unlock() {
  unlocked=await sound.unlock();
  updateControls();
}
function gesture(e) {
  if (sound.muted || [...controls].some(c=>c.button?.contains(e.target))) return;
  void unlock();
}
function seatLabel(actor) {
  if (actor==="p1" || actor==="p2") return "Player #"+actor.slice(1);
  return actor;
}
export function createMoveFeedback(host, button, volume) {
  if(!host) throw new Error("Move feedback requires a visible move panel");
  const entry={button,volume};
  if (!controls.size) {
    document.addEventListener("pointerdown",gesture,true);
    document.addEventListener("keydown",gesture,true);
  }
  controls.add(entry);
  async function toggle() {
    if (unlocked && !sound.muted) sound.setMuted(true);
    else {sound.setMuted(false); await unlock();}
    save();
    if (unlocked && !sound.muted) sound.play("ready");
  }
  function adjust() {
    sound.setVolume(Number(volume.value)/100);
    if(!sound.muted) void unlock();
    save();
  }
  button?.addEventListener("click",toggle);
  volume?.addEventListener("input",adjust);
  updateControls();
  let timer,queue=[];
  const idleListeners=new Set();
  function notifyIdle() {
    for(const resolve of idleListeners) resolve();
    idleListeners.clear();
  }
  const root=host.closest("dialog, #table-frame, body") || document;
  function clear() {
    clearTimeout(timer);timer=undefined;queue=[];
    clearMoveVisual(host);
    notifyIdle();
  }
  function unit(id,seat) {
    if(id==null) return null;
    const nodes=root.querySelectorAll('[data-cue-unit="'+CSS.escape(String(id))+'"]');
    return [...nodes].find(n=>!seat || n.closest("[data-cue-seat]")?.dataset.cueSeat===seat) || nodes[0];
  }
  const zones={ready:"leader",coin:"leader",first:"leader",deal:"deck",keep:"hand",mulligan:"hand",draw:"deck",
    shuffle:"deck",refresh:"cost",don:"cost",attach:"cost",play:"characters",stage:"stage",event:"trash",attack:"leader",
    block:"characters",counter:"hand",damage:"life",life:"life",trigger:"life",ko:"trash",trash:"trash",reveal:"life",
    search:"deck",return:"deck",turn:"leader",victory:"leader"};
  function next() {
    const cue=queue.shift();
    if (!cue) { timer=undefined;notifyIdle();return; }
    const modal=document.querySelector("dialog[open]");
    if (document.hidden || !host.isConnected || (modal && !modal.contains(host))) {clear();return;}
    const tableVisible=!cue.table || root.querySelector('[data-cue-table="'+CSS.escape(String(cue.table))+'"]');
    const row=tableVisible && cue.actor && root.querySelector('[data-cue-seat="'+CSS.escape(String(cue.actor))+'"]');
    const zone=zones[cue.family];
    const target=tableVisible && (unit(cue.targetId) || (zone && row && row.querySelector('[data-cue-zone="'+zone+'"]')));
    const actor=[cue.table && "Table "+cue.table,seatLabel(cue.actor)].filter(Boolean).join(" · ");
    const label=cue.repeat>1?cue.label+" ×"+cue.repeat:cue.label;
    showMoveVisual({...cue,label,actor},{host,target,source:tableVisible && unit(cue.sourceId)});
    sound.play(cue.family);
    timer=setTimeout(next,queue.length>8 ? 90 : queue.length>2 ? 165 : 320);
  }
  function visibility(){if(document.hidden)clear();}
  document.addEventListener("visibilitychange",visibility);
  return {
    enqueue(cues) { if(!document.hidden && cues?.length) {queue.push(...cues);if(timer===undefined)next();} },
    whenIdle() { return timer===undefined ? Promise.resolve() : new Promise(resolve=>idleListeners.add(resolve)); },
    clear,
    dispose() {
      clear();controls.delete(entry);
      document.removeEventListener("visibilitychange",visibility);
      button?.removeEventListener("click",toggle);volume?.removeEventListener("input",adjust);
      if(!controls.size){document.removeEventListener("pointerdown",gesture,true);document.removeEventListener("keydown",gesture,true);}
    },
  };
}
