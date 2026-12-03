import {createMoveFeedback} from "/benchmark-tables/move-assets/move-feedback.mjs";
import {commandCue, observationCues} from "/benchmark-tables/move-assets/move-cues.mjs";
const dialog = document.createElement("dialog");
dialog.className = "opai-spectator";
dialog.setAttribute("aria-labelledby", "opai-spectator-title");
dialog.innerHTML = `
  <header><div><small>OPAI · Live tables</small><h2 id="opai-spectator-title">Watch a match</h2></div><button type="button" data-close aria-label="Close spectator">Close</button></header>
  <label>Series <select aria-label="Benchmark series"><option value="karoo">Karoo · 100 mirrors</option><option value="original">DeepSeek · three leaders</option></select></label>
  <label>Table <select aria-label="Watch table"></select></label>
  <p data-phase role="status"></p>
  <div data-replay hidden><button type="button" data-play>Replay game</button><input data-seek type="range" min="0" value="0" aria-label="Replay move"><span data-position></span></div>
  <div class="opai-cue-controls"><button type="button" data-sound aria-pressed="false">Sound off</button><label>Volume <input data-volume type="range" min="0" max="100" value="35"></label></div>
  <div data-cue-host class="move-cue-host"></div>
  <div data-boards></div><h3>Recent moves</h3><ol data-actions></ol>`;
document.body.append(dialog);

const find = selector => dialog.querySelector(selector);
const pick = find("[aria-label='Watch table']");
const seriesPick = find("[aria-label='Benchmark series']");
const query = new URLSearchParams(location.search);
const cohort=query.get("cohort");
const seriesUrl={karoo:"/benchmark-tables/karoo-mirror-20261201/status.json",original:"/deepseek-live.json"};
if(cohort && /^[a-z0-9-]{1,80}$/.test(cohort) && !Object.hasOwn(seriesUrl,cohort)){
  seriesUrl[cohort]="/benchmark-tables/"+cohort+"/status.json";
  seriesPick.add(new Option("Selected benchmark",cohort));
}
seriesPick.value = query.get("cohort") === "karoo" || !location.pathname.endsWith("deepseek-benchmark.html") ? "karoo" : "original";
if(Object.hasOwn(seriesUrl,cohort))seriesPick.value=cohort;
const phase = find("[data-phase]");
const playback = find("[data-replay]");
const playButton = find("[data-play]");
const seek = find("[data-seek]");
const feedback = createMoveFeedback(find("[data-cue-host]"), find("[data-sound]"), find("[data-volume]"));
let previousFrame;
let fileBase = "", playOnLoad = false;
let selected = 0, generation = 0, pollTimer, playTimer, lastFrame = "", replay, position = 0, downloading;
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function owner(frame, seat) {
  return seat === frame.opponent ? frame.opponentName : (frame.localName ?? "OPAI");
}
function player(seat, data, frame) {
  const box = element("section");
  box.dataset.cueSeat=seat;
  box.append(element("h3", owner(frame, seat) + " · " + data.leader.name),
    element("p", "Life " + data.life + " · Hand " + data.hand + " · Deck " + data.deck + " · Trash " + data.trash),
    element("p", "DON!! " + data.activeDon + " active / " + data.restedDon + " rested"));
  const field = element("div", undefined, "opai-field");
  field.dataset.cueZone="characters";
  for (const c of [data.leader, ...data.characters, ...(data.stage ? [data.stage] : [])]) {
    const tile = element("div", undefined, "opai-unit");
    if(c===data.leader)tile.dataset.cueZone="leader";
    if(c===data.stage)tile.dataset.cueZone="stage";
    const img = element("img");
    img.alt = ""; img.loading = "lazy"; img.src = "/thumbnails/" + encodeURIComponent(c.id) + ".webp";
    img.addEventListener("error", () => { img.hidden = true; }, {once: true});
    const labels = [c.power == null ? null : c.power + " power", c.rested ? "rested" : "active", c.don ? c.don + " DON!!" : null];
    tile.append(img, element("b", c.name), element("span", labels.filter(Boolean).join(" · ")));
    field.append(tile);
  }
  box.append(field);
  return box;
}
// Older spectator journals retain the public announcement but lack the command type.
function recordedType(move) {
  if (move.type) return move.type;
  const text = String(move.action ?? "");
  if (/ attacks /i.test(text)) return "DECLARE_ATTACK";
  if (/^attaches /i.test(text)) return "ATTACH_DON";
  if (/ blocks$/i.test(text)) return "DECLARE_BLOCKER";
  if (/^plays /i.test(text)) return "PLAY_CARD";
  if (/^counters with /i.test(text)) return "USE_COUNTER";
  if (/^advances to /i.test(text)) return "ADVANCE_PHASE";
  if (/^targets /i.test(text)) return "SELECT_TARGET";
  if (/^activates /i.test(text)) return "ACTIVATE_EFFECT";
  return text.toUpperCase().replaceAll(" ", "_");
}
function publicSnapshot(frame) {
  function counts(seat) {
    const player = frame.players[seat];
    // The compact spectator board identifies printings, not individual instances.
    return {lifeCount:player.life, deckCount:player.deck, handCount:player.hand,
      activeDon:player.activeDon, restedDon:player.restedDon, trashCount:player.trash,
      leader:player.leader, board:[], total:player.activeDon+player.restedDon+(player.leader.don??0)+player.characters.reduce((sum,c)=>sum+(c.don??0),0)};
  }
  return {activePlayer:"p1", self:counts("p1"), opponent:counts("p2"), phase:frame.phase,turn:frame.turn, turnPlayer:frame.turnPlayer,winner:frame.winner};
}
function render(frame, audible = true) {
  const who = seat => owner(frame, seat);
  const cues=[];
  if (audible && previousFrame && frame.revision > previousFrame.revision && !document.hidden && dialog.open) {
    const fresh = frame.log.filter(move => move.revision > previousFrame.revision);
    for(const move of fresh){
      const cue = commandCue({type:recordedType(move)}, {actor:move.seat,phase:previousFrame.step??previousFrame.phase});
      if(!move.type && /^counters with /i.test(move.action))cue.label="Use counter";
      cues.push({...cue,detail:move.action});
    }
    // State differences can be attributed to an action only for adjacent frames.
    if (frame.revision === previousFrame.revision + 1) {
      cues.push(...observationCues(publicSnapshot(previousFrame),publicSnapshot(frame)));
    }
  }
  previousFrame = frame;
  phase.textContent = frame.winner ? who(frame.winner) + " won · Turn " + frame.turn + " · " + frame.revision + " moves" :
    "Turn " + frame.turn + " · " + who(frame.turnPlayer) + "’s turn · " +
    [...new Set([frame.phase, frame.step].filter(Boolean))].join(" / ").replaceAll("_", " ") +
    " · " + who(frame.acting) + " to act · Move " + frame.revision;
  find("[data-boards]").replaceChildren(...["p1", "p2"].map(seat => player(seat, frame.players[seat], frame)));
  find("[data-actions]").replaceChildren(...frame.log.slice().reverse().map(m => element("li", "#" + m.revision + " · " + who(m.seat) + " · " + m.action)));
  feedback.enqueue(cues);
}
async function getJson(path) {
  const response = await fetch(path, {cache: "no-store", signal: AbortSignal.timeout(30000)});
  if (!response.ok) throw Error("Table data unavailable");
  return response.json();
}
function pause() {
  clearInterval(playTimer);
  playTimer = undefined;
  playButton.textContent = replay && position < replay.frames.length - 1 ? "Play" : "Replay game";
}
function resetReplay() {
  pause();
  feedback.clear();
  previousFrame=undefined;
  replay = undefined;
  downloading = undefined;
  playButton.disabled = false;
  playButton.textContent = "Replay game";
  playback.hidden = true;
  lastFrame = "";
}
function drawMove(index, audible = false) {
  if (!replay) return;
  position = Math.max(0, Math.min(index, replay.frames.length - 1));
  const state = replay.frames[position];
  const log = replay.frames.slice(Math.max(1, position - 13), position + 1).map(frame => frame.action);
  render({...replay, ...state, players: {p1: replay.boards[state.p1], p2: replay.boards[state.p2]}, log},audible);
  seek.value = position;
  find("[data-position]").textContent = position + " / " + (replay.frames.length - 1);
  if (position === replay.frames.length - 1) pause();
}
async function loadReplay() {
  if (replay) return replay;
  const current = generation;
  try {
    playButton.disabled = true;
    downloading ??= getJson(fileBase + ".replay.json");
    const result = await downloading;
    if (generation !== current || !dialog.open) return;
    replay = result;
    return replay;
  } catch {
    if (generation === current) {
      downloading = undefined;
      phase.textContent = "Couldn’t load the replay. Tap Replay game to try again.";
    }
  } finally {
    if (generation === current) playButton.disabled = false;
  }
}
playButton.onclick = async () => {
  if (playTimer) { pause(); feedback.clear(); return; }
  if (!await loadReplay()) return;
  drawMove(position >= replay.frames.length - 1 ? 0 : position);
  playButton.textContent = "Pause";
  playTimer = setInterval(() => drawMove(position + 1,true), 850);
};
seek.oninput = async () => {
  const target = Number(seek.value);
  if (!await loadReplay()) return;
  pause(); feedback.clear(); drawMove(target);
};
async function poll(current) {
  try {
    const status = await getJson(seriesUrl[seriesPick.value]);
    if (current !== generation) return;
    const available = status.games.filter(g => g.revision || g.winner);
    if (!available.length) { phase.textContent = status.state + " · Waiting for the first move."; return; }
    if (!available.some(g => g.match === selected)) selected = (available.find(g => !g.winner) ?? available[0]).match;
    const tableState = seriesPick.value + available.map(g => g.match + "/" + Boolean(g.winner)).join(",");
    if (pick.dataset.state !== tableState) {
      pick.replaceChildren(...available.map(g => new Option("Game " + g.match + " · " + (g.mode ?? g.deck) + " · " + (g.winner ? "Finished" : "Live"), g.match)));
      pick.dataset.state = tableState;
    }
    pick.value = String(selected);
    if (replay) return;
    const entry = available.find(g => g.match === selected);
    fileBase = "/benchmark-tables/" + (entry.series ?? "deepseek-flash-30-20261201") + "/" + (entry.table ?? selected);
    const frame = await getJson(fileBase + ".json");
    if (current !== generation || replay) return;
    const key = selected + "/" + frame.revision;
    if (lastFrame === key) return;
    lastFrame = key;
    render(frame);
    if (frame.replayAvailable) {
      playback.hidden = false;
      seek.max = position = frame.revision;
      seek.value = position;
      find("[data-position]").textContent = position + " / " + position;
      if (playOnLoad) { playOnLoad = false; playButton.click(); }
    }
  } catch {
    if (current === generation && !replay) {
      lastFrame = "";
      phase.textContent = "Reconnecting to the table…";
    }
  } finally {
    // Schedule after the response so a slow mobile connection can finish each poll.
    if (current === generation && dialog.open) pollTimer = setTimeout(() => poll(current), 2000);
  }
}
function watch(number, autoPlay = false) {
  playOnLoad = autoPlay;
  generation++;
  selected = Number(number) || 0;
  clearTimeout(pollTimer);
  resetReplay();
  if (!dialog.open) dialog.showModal();
  poll(generation);
}
document.addEventListener("click", event => {
  const button = event.target.closest("[data-watch-game]");
  if (button) { if(button.dataset.watchSeries)seriesPick.value=button.dataset.watchSeries; watch(button.dataset.watchGame, button.dataset.replay === "true"); }
});
find("[data-close]").onclick = () => dialog.close();
dialog.addEventListener("close", () => { generation++; clearTimeout(pollTimer); resetReplay(); });
pick.onchange = () => watch(pick.value);
seriesPick.onchange = () => watch(0);
if (query.has("watch")) watch(query.get("watch"));
