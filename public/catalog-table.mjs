import {createMoveFeedback} from "./benchmark-tables/move-assets/move-feedback.mjs";
import {catalogTransitions} from "./benchmark-tables/move-assets/move-cues.mjs";
import {deckDestinations} from "./deck-destinations.mjs";
import { faceUpEntry, fieldCard } from "./field-card.mjs";
import { requestTable } from "./table-request.mjs";
import {renderThrows, resultText} from "./rps-opening.mjs";
const el = (id) => document.getElementById(id);
let obs,
  aiPaused = false, aiTimer,
  running = false, watchGeneration = 0, renderGeneration = 0,
  busy = false;
async function request(action, body) {
  const r = await requestTable(
    () =>
      fetch(
        "/api/catalog-match/" + action,
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-OP-Client":"browser" },
              body: JSON.stringify(body),
            }
          : {},
      ),
    () => {
      el("status").textContent = "The server is busy. Retrying this decision…";
    },
  );
  const v = await r.json();
  if (!r.ok) {
    const error = Error(v.error || "Request failed");
    error.status = r.status;
    throw error;
  }
  return v;
}
function pretty(value) { return String(value).toLowerCase().replaceAll("_"," ").replace(/^./, c=>c.toUpperCase()); }
const feedback=createMoveFeedback(el("match-feedback"),el("sound"),el("move-volume"));
let lastFeedbackView;
function presentMoves() {
  const cues=catalogTransitions(lastFeedbackView,obs);
  lastFeedbackView=obs;
  feedback.enqueue(cues);
}
const model = el("ai-model");
model.value = localStorage.getItem("table-ai-model") || "";
const seatNumber = {p1:1,p2:2,A1:1,B1:2,A2:3,B2:4};
function tableSeats(view) {
  if (view.ruleset === "buddy")
    return ["A1","A2","B1","B2"].map(seat => [seat, view.players.find(p => p.seat === seat)]);
  const seats = view.activeTable ? ["A" + view.activeTable, "B" + view.activeTable] : ["p1","p2"];
  const selfSeat = view.self.seat || view.activePlayer;
  return seats.map(seat => [seat, seat === selfSeat ? view.self : view.opponent]);
}
const phaseNames = {REFRESH:"Refresh phase",DRAW:"Draw phase",DON:"DON!! phase",MAIN:"Main phase",END:"End phase"};
const stepNames = {
  ATTACK_STEP:"Attack step", BLOCK_STEP:"Block step", COUNTER_STEP:"Counter step", DAMAGE_STEP:"Damage step",
  SELECT_TARGET:"Select targets", ARRANGE_TOP_CARDS:"Arrange cards", OPTIONAL_EFFECT:"Optional effect",
  PLAYER_CHOICE:"Effect choice", REDISTRIBUTE_DON:"Redistribute DON!!", REVEAL_TRIGGER:"Trigger decision",
  TRIGGER:"Trigger decision", ARK:"Ark Noah effect", OKIKU:"Okiku effect", BOOST:"Choose a power target",
  FRANKY_STAGE:"Choose a Stage"
};
function turnPanel(view, seats) {
  const opening = view.prompt?.effectDescription;
  const decidingFirst = opening === "PREGAME_FIRST_OR_SECOND";
  const mulligan = opening === "PREGAME_MULLIGAN";
  const inTurn = Boolean(phaseNames[view.turnPhase]) && !view.winner && !decidingFirst && !mulligan;
  const seatLabel = seat => {
    const p = seats.find(([key]) => key === seat)?.[1];
    return p ? "#" + seatNumber[seat] + " " + p.leader.name : seat;
  };
  const turnLabel = view.ruleset === "buddy" || Number.isInteger(view.turnSequence)
    ? "Turn " + (view.turnSequence ?? view.turn) : "Round " + view.turn;
  el("turn-count").hidden = false;
  el("turn-count").textContent = (view.activeTable ? "Table " + view.activeTable + " · " : "") +
    (view.winner ? "Final" : inTurn ? turnLabel + (view.extraTurnActive ? " · Extra turn" : "") : "Setup");
  let phase = view.winner ? "Match complete" : decidingFirst ? "Choose first player" :
    mulligan ? "Mulligan" : phaseNames[view.turnPhase] || pretty(view.turnPhase);
  if (!view.winner && !decidingFirst && !mulligan) {
    const step = view.battleStep;
    const decision = view.prompt?.promptType || (view.phase !== view.turnPhase ? view.phase : null);
    const labels = [...new Set([step,decision].filter(Boolean).map(key => stepNames[key] || pretty(key)))];
    for (const label of labels) phase += " · " + label;
  }
  el("current-phase").textContent = phase;
  el("turn-facts").hidden = false;
  el("turn-owner").textContent = inTurn ? seatLabel(view.turnPlayer) : view.winner ? "Complete" : "Before turn 1";
  el("decision-player").textContent = view.winner ? "Complete" : seatLabel(view.activePlayer);
  el("first-player").textContent = seatLabel(view.firstPlayer) || (decidingFirst ? "Choosing…" : "Unavailable");
  el("extra-turn-row").hidden = !view.extraTurnSeats?.length;
  el("extra-turn-seats").textContent = (view.extraTurnSeats || []).map(seatLabel).join(" → ");
  const restrictions = view.boardRestrictions ?? [];
  el("restriction-row").hidden = !restrictions.length;
  el("field-restrictions").replaceChildren(...restrictions.map(r => {
    const note = document.createElement("p");
    const actor = seatLabel(r.controller);
    const scope = r.scope === "SELF" ? "its controller" : r.scope === "OPPONENT" ? "opposing player" : "";
    note.textContent = [pretty(r.type), scope, r.duration && pretty(r.duration), r.source && (r.source + (actor ? " · " + actor : ""))]
      .filter(Boolean).join(" · ");
    if (r.sourceText) {
      const source = document.createElement("small");
      source.textContent = r.sourceText;
      note.append(source);
    }
    return note;
  }));
  el("status").textContent = view.winner ? (view.winner === "Draw" ? "Draw" : "Winner · " + seatLabel(view.winner)) :
    decidingFirst ? (view.opening?.method === "rps" ? resultText(view.opening.history.at(-1)) :
      seatLabel(view.activePlayer) + " won the coin flip.") + " Choose who goes first." :
    mulligan ? "Keep your opening hand or mulligan all five cards once." : "";
  return inTurn;
}
function fieldLabels(view, showChoices) {
  const labels = new Map();
  const add = (id, label) => {
    if (id == null) return;
    if (!labels.has(id)) labels.set(id, new Set());
    labels.get(id).add(label);
  };
  add(view.battle?.attackerInstanceId ?? view.battle?.from, "Attacking");
  add(view.battle?.targetInstanceId ?? view.battle?.to, "Defending");
  if (!showChoices) return labels;
  for (const {command} of view.legalActions) {
    if (command.type === "DECLARE_ATTACK") add(command.attackerInstanceId, "Can attack");
    if (command.type === "DECLARE_BLOCKER") add(command.blockerInstanceId, "Can block");
    if (command.type === "ACTIVATE_EFFECT") add(command.cardInstanceId ??
      (view.ruleset === "buddy" ? view.self.leader.instanceId : null), "Can activate");
  }
  return labels;
}
const controllers = Array.from({length:4},(_,i)=>el("controller"+(i+1)));
const controller = seat => {
  const selector=controllers[seatNumber[seat]-1],saved=obs?.controllers?.[seat];
  if(!saved || saved===selector.value)return selector;
  return {value:saved,selectedOptions:[Array.from(selector.options).find(o=>o.value===saved) ?? {text:saved}]};
};
const neuralName="localopaimodelv0";
let neuralSetup;
const modelFor = seat => {
  const value=controller(seat).value;
  return value.startsWith("gpt-") || value===neuralName ? value : "";
};
const computerSeat = seat => !["human","external"].includes(controller(seat).value);
const driver = el("driver");
driver.value = localStorage.getItem("catalog-seat-control") || "all";
const options = [["human","Human"],["builtin","localopaienginev0 · hands, decks and Life"],["coached","localopaienginev0 + Astra observer (uses Codex)"],["fair-local","localopaienginev0 · standard visibility"],["life-only","localopaienginev0 · both Life piles"],["open-hand","localopaienginev0 · opposing hand"],["deck-order","localopaienginev0 · both deck orders"],["external","External API"],
  ...Array.from(model.options).filter(o=>o.value).map(o=>[o.value,o.text])];
function presetSeat(index) {
  if(driver.value==="all" || (driver.value==="first" && index===0)) return "human";
  return model.value || (driver.value==="codex" ? "gpt-6-astra" : "builtin");
}
const searchLevels=controllers.map((_,i)=>{
  const select=el("search-level"+(i+1));
  for(let n=0;n<=10;n++)select.add(new Option(n===0?"0 - Off":String(n),String(n)));
  select.value=localStorage.getItem("opai-search-level-"+i)??"5";
  select.onchange=()=>localStorage.setItem("opai-search-level-"+i,select.value);
  return select;
});
function updateLevels(){controllers.forEach((c,i)=>{searchLevels[i].disabled=el("format").value==="2v2"||!["builtin","coached"].includes(c.value);});}
function changed() {
  updateLevels();
  localStorage.setItem("catalog-seat-control",driver.value);
  controllers.forEach((select,i)=>localStorage.setItem("table-controller-"+i,select.value));
  aiPaused=false;
  pause();
  if(obs) render();
}
controllers.forEach((select,i)=>{
  for(const [value,label] of options) select.add(new Option(label,value));
  select.value=driver.value==="custom" ? localStorage.getItem("table-controller-"+i) || "human" : presetSeat(i);
  select.onchange=()=>{driver.value="custom";changed();};
});
updateLevels();
function deckComposition(text){
  const counts=new Map();
  for(const line of text.trim().split(/\r?\n/)){
    if(!line.trim())continue;
    const match=line.trim().toUpperCase().match(/^(\d+)\s*X\s*([A-Z0-9]+-\d{3})(?:AA\d*)?$/);
    if(!match){
      if(/^\d+\s*X\s*(?:DON-|BACK-)/i.test(line.trim()))continue;
      return "";
    }
    counts.set(match[2],(counts.get(match[2])??0)+Number(match[1]));
  }
  return JSON.stringify([...counts].sort(([a],[b])=>a.localeCompare(b)));
}
function neuralOptions(eligible,reset=false){
  const enabled=Boolean(neuralSetup?.available && eligible);
  for(const select of [model,...controllers]){
    select.querySelector('option[value="'+neuralName+'"]').disabled=!enabled;
    if(reset && neuralSetup && !enabled && select.value===neuralName)select.value=select===model?"":"fair-local";
  }
}
function draftNeural(){
  const standard=neuralSetup && deckComposition(neuralSetup.deckText);
  neuralOptions(el("format").value==="1v1" && standard &&
    [el("one"),el("two")].every(input=>deckComposition(input.value)===standard));
}
neuralOptions(false);
fetch("/api/setup").then(r=>r.json()).then(({localAIVersion,neuralOpponent})=>{
  neuralSetup=neuralOpponent;
  el("load-neural").disabled=!neuralSetup?.available;
  if(obs)neuralOptions(obs.neuralEligible,true);else draftNeural();
  if(!localAIVersion)return;
  const label=localAIVersion+" · hands, decks and Life";
  for(const select of controllers)select.querySelector('option[value="builtin"]').textContent=el("format").value==="2v2"?"Buddy Battle AI":label;
  model.querySelector('option[value=""]').textContent=el("format").value==="2v2"?"Buddy Battle AI":label;
}).catch(()=>{});
driver.onchange=()=>{
  if(driver.value==="codex" && !model.value) model.value="gpt-6-astra";
  localStorage.setItem("table-ai-model",model.value);
  if(driver.value!=="custom") controllers.forEach((select,i)=>select.value=presetSeat(i));
  changed();
};
model.onchange=()=>{
  localStorage.setItem("table-ai-model",model.value);
  if(driver.value==="custom") return;
  if(driver.value!=="codex" || !model.value) driver.value="first";
  driver.onchange();
};
function renderLobby() {
  const {seats, ready, leaders, startsAt} = obs.lobby;
  const computer = computerSeat;
  el("driver-label").hidden = false;
  for(const id of ["scoreboard","match-history","match-jumps","turn-count","turn-facts","step","auto","pause-ai","forfeit","debug"]) el(id).hidden=true;
  for(const id of ["board","actions","selection"]) el(id).replaceChildren();
  el("status").textContent = "";
  el("checkpoint").textContent = "Lobby saved";
  if(obs.lobby.rps?.open){
    const rps=obs.lobby.rps;
    el("current-phase").textContent="Opening priority · Round "+rps.round;
    el("ready-message").textContent="Rock, paper, scissors · Throws are revealed together. The winner chooses who goes first.";
    renderThrows(el("ready-seats"),rps,leaders,seat=>controller(seat).value,
      (seat,hand)=>move("rps",{seat,round:rps.round,hand}));
    const next=rps.captains.find(seat=>computer(seat) && !rps.locked.includes(seat));
    el("pause-ai").hidden=!rps.captains.some(computer);
    el("pause-ai").textContent=aiPaused?"Resume AI":"Pause AI";
    aiTimer=setTimeout(async()=>{
      if(busy)return;
      if(next && !aiPaused)await move("rps",{seat:next,round:rps.round,automatic:true},true);
      else try{obs=await request("state");render();}catch{el("status").textContent="Connection interrupted. Reopen the match to resume.";}
    },700);
    return;
  }
  el("ready-message").textContent = startsAt ? "All players ready. Dealing shortly…" :
    "Confirm each seat to begin. AI seats prepare automatically.";
  el("ready-seats").replaceChildren(...seats.map((seat,i)=>{
    const button=document.createElement("button");
    button.textContent="Player #"+(i+1)+": "+leaders[seat]+" · "+(ready.includes(seat)?"Ready":controller(seat).value==="external"?"Waiting for API":computer(seat)?"AI preparing":"Accept ready");
    button.disabled=ready.includes(seat)||controller(seat).value!=="human";
    button.onclick=()=>move("ready",{seat});
    const back=new Image(19,27);back.alt="";back.src="/benchmark-tables/move-assets/backs/leader.webp";button.prepend(back);
    const profile=obs.lobby.strategies?.[seat];
    if(!profile)return button;
    const section=document.createElement("div"),plan=document.createElement("p");
    plan.textContent=[...profile.strengths,...profile.weaknesses,...profile.goals.slice(0,1),...profile.combos.filter(c=>c.onPlay && !c.leaderOnly).slice(0,2).map(c=>c.enablerName+' enables '+c.payoffName),...profile.counterplay.map(t=>'Against this deck: '+t)].join(" · ");
    section.append(button,plan);return section;
  }));
  if(aiPaused && seats.some(s=>computer(s)&&!ready.includes(s))) {
    const retry=document.createElement("button"); retry.textContent="Retry AI preparation";
    retry.onclick=()=>{aiPaused=false; render();}; el("ready-seats").append(retry); return;
  }
  const next=seats.find(s=>computer(s)&&!ready.includes(s));
  aiTimer=setTimeout(async()=>{

    if(busy) return;
    if(next && seats.every(s=>controller(s).value!=="human" || ready.includes(s)) && !aiPaused) {
      el("ready-message").textContent=modelFor(next) ? "Researching the matchup and preparing "+leaders[next]+"…" : "Preparing "+leaders[next]+"…";
      await move("ready",{seat:next,model:modelFor(next),controller:modelFor(next) || "local-ai"},true);
    } else {
      try { obs=await request("state"); render(); }
      catch { el("status").textContent="Connection interrupted. Reopen the match to resume."; }
    }
  },startsAt?Math.max(50,startsAt-Date.now()+40):800);
}
function render() {
  const generation=++renderGeneration;
  neuralOptions(obs.neuralEligible,true);
  clearTimeout(aiTimer);
  document.querySelector(".catalog-table").classList.add("match-started");
  el("waiting-room").hidden = !obs.lobby;
  if(obs.lobby){el("current-phase").textContent="Match preparation";renderLobby();presentMoves();return;}
  const team = obs.format === "2v2";
  const external = !obs.winner && controller(obs.activePlayer).value==="external";
  const computer = !obs.winner && (external || computerSeat(obs.activePlayer));
  el("driver-label").hidden = !!obs.winner;
  el("resume").hidden = true;
  el("scoreboard").hidden = !team;
  const buddy=obs.ruleset==="buddy";
  if(buddy){
    const title=document.createElement("h2");
    title.textContent="Buddy Battle · "+["A","B"].map(t=>"Team "+t+" Life "+obs.players.filter(p=>p.seat[0]===t).map(p=>p.lifeCount).join(" + ")).join("  /  ");
    el("scoreboard").replaceChildren(title);
  }else if (team) {
    const title = document.createElement("h2");
    title.textContent =
      "Round " +
      obs.round +
      " · Team A " +
      obs.score.A +
      " – " +
      obs.score.B +
      " Team B";
    el("scoreboard").replaceChildren(
      title,
      ...obs.tables.map((t) => {
        const p = document.createElement("p");
        const result = t.finished
          ? t.winner
            ? "Team " + t.winner + " won"
            : "Draw"
          : "Turn " + t.turn;
        p.textContent =
          "Table " +
          t.number +
          (t.points === 3 ? " · Priority" : "") +
          " · " +
          t.points +
          " points · A" +
          t.number +
          " " +
          t.leaders[0] +
          " vs B" +
          t.number +
          " " +
          t.leaders[1] +
          " · " +
          result;
        return p;
      }),
    );
  }
  const seats = tableSeats(obs);
  const inTurn = turnPanel(obs, seats);
  const labels = fieldLabels(obs, !computer && !obs.winner);
  el("match-jumps").hidden = false;
  el("jump-actions").hidden = computer || !!obs.winner;
  el("checkpoint").textContent = "Saved · Move " + obs.revision + (obs.winner ? " · Match complete" :
    computer ? " · " + (aiPaused ? "AI paused" : controller(obs.activePlayer).selectedOptions[0].text + " to act") :
    " · Choose an action for " + obs.activePlayer);
  el("match-history").hidden = false;
  const events = (obs.log || []).slice().reverse().map(e => {
    const li = document.createElement("li");
    const n = e.turnSequence ?? e.turn;
    const turn = n === 0 ? "Setup" : (buddy || Number.isInteger(e.turnSequence) ? "Turn " : "Round ") + n;
    li.textContent = (e.table ? "Table " + e.table + " · " : "") + turn + " · " + e.player + " · " + pretty(e.action) + (e.controller?" · "+({"local-ai":buddy?"Buddy Battle AI":"localopaienginev0","gpt-6.2-astra":"Astra AI"}[e.controller] || e.controller):"") + (e.reason?" — "+e.reason:"") + (e.shortTerm?" · Now: "+e.shortTerm:"") + (e.longTerm?" · Later: "+e.longTerm:"");
    const phases = (e.cues || []).filter(c => Object.values(phaseNames).includes(c.label)).map(c => c.label);
    if (phases.length) {
      const line = document.createElement("span");
      line.className = "phase-history";
      line.textContent = phases.join(" → ");
      li.append(line);
    }
    if(e.strategyChecks?.length)li.append(document.createTextNode(" | "+e.strategyChecks.map(c=>c.category+" "+(c.met?"met":"review")).join(", ")));
    if(e.observerNote)li.append(document.createTextNode(" | Astra note: "+e.observerNote.suggestion+" - "+e.observerNote.note));
    return li;
  });
  el("match-events").replaceChildren(...(events.length ? events : ["Match dealt."]));
  el("board").classList.toggle("buddy-board",buddy);
  el("board").replaceChildren(
    ...seats.map(([seat,p]) => {
      const row = document.createElement("section"),
        title = document.createElement("h2");
      row.classList.toggle("turn-owner", inTurn && seat === obs.turnPlayer);
      row.dataset.cueSeat=seat;
      if(team&&!buddy)row.dataset.cueTable=obs.activeTable;
      if(buddy)row.dataset.team=p.seat[0];
      title.textContent = "Player #" + seatNumber[seat] + ": " + p.leader.name+(buddy?" · "+seat:"");
      if (!obs.winner && seat === obs.activePlayer) {
        const tag = document.createElement("span");
        tag.className = "decision-badge";
        tag.textContent = inTurn && seat !== obs.turnPlayer ? "Responding" : "To act";
        title.append(tag);
      }
      const costArea = document.createElement("div");
      costArea.className = "cost-summary";costArea.dataset.cueZone="cost";
      costArea.textContent = "Cost Area · " + p.activeDon + " active DON!! · " + p.restedDon + " rested";
      row.append(title,costArea);
      const zones=document.createElement("div");
      zones.className="card-piles";
      for(const [key,label,n,back] of [
        ["deck","Deck",p.deckCount,"regular"],["hand","Hand",p.handCount,"regular"],
        ["trash","Trash",p.trash.length,null],["don","DON!! Deck",p.donDeckCount,"don"],
        ["life","Life",p.lifeCount,(p.lifeCount>(p.faceUpLife?.length || 0))?"regular":null],
      ]){
        const pile=document.createElement("span");pile.dataset.cueZone=key;
        if(n>0 && back){const icon=new Image(17,24);icon.alt="";icon.src="/benchmark-tables/move-assets/backs/"+back+".webp";pile.append(icon);}
        pile.append(document.createTextNode(label+" "+n));zones.append(pile);
      }
      row.append(zones);
      const field=document.createElement("div");
      field.className="field-cards";field.dataset.cueZone="characters";
      const onField = (c, role) => fieldCard(c, role, {stateLabels:labels.get(c.instanceId)});
      field.append(onField(p.leader,"Leader"),...p.board.map(c=>onField(c,"Character")));
      if(p.stage) field.append(onField(p.stage,"Stage"));
      row.append(field);
      for (const [label, cards] of [
        ["Hand", computer || obs.winner ? undefined : p.hand],
        ["Trash", p.trash],
        ["Face-up Life", p.faceUpLife],
      ]) {
        if (!cards?.length) continue;
        const zone = document.createElement("div"),
          heading = document.createElement("h3");
        zone.dataset.cueZone = { Hand: "hand", Trash: "trash", "Face-up Life": "life" }[label];
        heading.textContent = label + " (" + cards.length + ")";

        zone.append(heading, ...cards.map(c => faceUpEntry(c, label)));
        row.append(zone);
      }
      return row;
    }),
  );
  el("actions").replaceChildren(
    ...(computer ? [] : obs.legalActions.filter(a=>!a.orderVariant && !(buddy&&a.command.type==="ATTACH_DON"&&a.command.count>1))).map((a) => {
      const b = document.createElement("button");
      b.textContent = a.command?.choiceId==="REDRAW" ? "Mulligan · redraw five" : a.summary;
      b.onclick = () => move("act", { actionId: a.actionId });
      return b;
    }),
  );
  if (!computer) selection();
  else el("selection").replaceChildren();
  el("step").hidden = el("auto").hidden = !!obs.winner;
  el("forfeit").hidden = !!obs.winner || computer;
  el("debug").hidden = computer || !!obs.winner;
  el("prompt").textContent = JSON.stringify(
    obs.prompt || obs.legalActions,
    null,
    2,
  );
  el("pause-ai").hidden = !!obs.winner;
  el("pause-ai").textContent = aiPaused ? "Resume AI" : "Pause AI";
  if(driver.value==="custom") el("auto").hidden=true;
  if(external) el("step").hidden=true;
  presentMoves();
  if (obs.rulesHold) {
    pause();
    for (const id of ["step","auto","debug","pause-ai"]) el(id).hidden=true;
    el("selection").replaceChildren();
    el("status").textContent = obs.rulesHold;
    el("checkpoint").textContent = "Saved · Match paused for rules review";
    return;
  }
  if (obs.winner) pause();
  else if(external) aiTimer=setTimeout(async()=>{
    try {obs=await request("state");render();}
    catch(e){el("status").textContent=e.message;}
  },1000);
  else if (computer && !aiPaused && !running)
    aiTimer = setTimeout(async () => {
      await feedback.whenIdle();
      if (generation === renderGeneration && !aiPaused && !running && !busy) await move("bot", {}, true);
    }, 240);
}
function selection() {
  const area = el("selection");
  area.replaceChildren();
  const prompt = obs.prompt;
  if(!prompt){
    if(obs.playSlots?.some(p=>p.slots.length>1)){
      const label=document.createElement("label"),slot=document.createElement("select");
      const card=document.createElement("select"),submit=document.createElement("button");
      label.textContent="Play a Character into an empty slot ";
      card.setAttribute("aria-label","Character to play");slot.setAttribute("aria-label","Character Area slot");
      for(const p of obs.playSlots)card.add(new Option(p.name,p.cardInstanceId));
      const refresh=()=>slot.replaceChildren(...obs.playSlots.find(p=>p.cardInstanceId===card.value).slots.map(i=>new Option("Slot "+(i+1),String(i))));
      card.onchange=refresh;refresh();
      submit.textContent="Play in selected slot";
      submit.onclick=()=>move("act",{command:{type:"PLAY_CARD",cardInstanceId:card.value,position:Number(slot.value)}});
      label.append(card,slot,submit);area.append(label);
    }
    const attach=obs.legalActions.filter(a=>a.command.type==="ATTACH_DON"&&a.command.count===1);
    if(attach.length && obs.self.activeDon>1){
      const recipient=document.createElement("select"),amount=document.createElement("select"),submit=document.createElement("button");
      recipient.setAttribute("aria-label","DON!! recipient");amount.setAttribute("aria-label","DON!! quantity");
      for(const a of attach)recipient.add(new Option(a.summary,a.command.targetInstanceId));
      for(let n=1;n<=obs.self.activeDon;n++)amount.add(new Option(String(n),String(n)));
      submit.textContent="Attach selected DON!!";
      submit.onclick=()=>move("act",{command:{type:"ATTACH_DON",targetInstanceId:recipient.value,count:Number(amount.value)}});
      area.append(recipient,amount,submit);
    }
  }
  if (prompt?.promptType === "ARRANGE_TOP_CARDS") {
    const list = document.createElement("ol");
    const text = document.createElement("p");
    text.textContent = prompt.effectDescription;
    area.append(text, list);
    for (const card of prompt.cards) {
      const row = document.createElement("li"),
        check = document.createElement("input"),
        label = document.createElement("label");
      check.type = "checkbox";
      check.disabled = prompt.maxKeep===0 || !(
        prompt.validTargets ?? prompt.cards.map((c) => c.instanceId)
      ).includes(card.instanceId);
      label.append(check, "Keep " + card.cardId);
      row.append(label);
      for (const [caption, delta] of [
        ["Earlier", -1],
        ["Later", 1],
      ]) {
        const btn = document.createElement("button");
        btn.textContent = caption;
        btn.onclick = () => {
          if (delta < 0 && row.previousElementSibling)
            list.insertBefore(row, row.previousElementSibling);
          if (delta > 0 && row.nextElementSibling)
            list.insertBefore(row.nextElementSibling, row);
        };
        row.append(btn);
      }
      row.dataset.instance = card.instanceId;
      list.append(row);
    }
    const submit = document.createElement("button");
    const destination = document.createElement("select");
    if (prompt.restDestination?.toUpperCase() === "TOP_OR_BOTTOM") {
      const label = document.createElement("label");
      label.textContent = "Return remaining cards to";
      destination.add(new Option("Top of deck", "top"));
      destination.add(new Option("Bottom of deck", "bottom"));
      label.append(destination);
      area.append(label);
    }
    submit.textContent = "Confirm card order";
    submit.onclick = () => {
      const ordered = [...list.children];
      const kept = ordered
        .filter((r) => r.querySelector("input").checked)
        .map((r) => r.dataset.instance);
      if (kept.length > (prompt.maxKeep ?? 1)) {
        el("status").textContent = "Too many cards selected.";
        return;
      }
      move("act", {
        command: {
          type: "ARRANGE_TOP_CARDS",
          keptCardInstanceId: kept[0] || "",
          keptCardInstanceIds: kept,
          orderedInstanceIds: ordered
            .map((r) => r.dataset.instance)
            .filter((id) => !kept.includes(id)),
          destination:
            destination.value || deckDestinations(prompt)[0],
          promptId: obs.promptId,
        },
      });
    };
    area.append(submit);
    return;
  }
  if (prompt?.promptType === "REDISTRIBUTE_DON") {
    const field = [obs.self.leader, ...obs.self.board],
      sources = [];
    for (const host of field.filter((c) =>
      prompt.validSourceCardIds.includes(c.instanceId),
    )) {
      for (const don of host.attachedDon) {
        const label = document.createElement("label"),
          select = document.createElement("select");
        label.append("DON!! on " + host.name, select);
        area.append(label);
        select.add(new Option("Keep attached", ""));
        for (const target of field.filter(
          (c) => prompt.validTargetCardIds.includes(c.instanceId) && c !== host,
        ))
          select.add(new Option(target.name, target.instanceId));
        sources.push({ don, host, select });
      }
    }
    const submit = document.createElement("button");
    submit.textContent = "Confirm DON!! transfers";
    for(const s of sources)s.select.onchange=()=>{submit.disabled=sources.filter(item=>item.select.value).length>prompt.maxTransfers;};
    area.append("Move up to "+prompt.maxTransfers+" DON!!");
    submit.onclick = () =>
      move("act", {
        command: {
          type: "REDISTRIBUTE_DON",
          promptId: obs.promptId,
          transfers: sources
            .filter((s) => s.select.value)
            .map((s) => ({
              fromCardInstanceId: s.host.instanceId,
              donInstanceId: s.don,
              toCardInstanceId: s.select.value,
            })),
        },
      });
    area.append(submit);
    return;
  }
  if (prompt?.promptType !== "SELECT_TARGET" || prompt.countMax <= 1) return;
  const title = document.createElement("h3");
  title.textContent =
    prompt.instruction ||
    "Select " + prompt.countMin + "–" + prompt.countMax + " targets";
  area.append(title);
  const details=[];
  if(prompt.aggregateConstraint){
    const {property,operator,value}=prompt.aggregateConstraint;
    details.push("Combined "+property+" "+operator+" "+value);
  }
  if(prompt.uniquenessConstraint)details.push("Different "+prompt.uniquenessConstraint.field+" values");
  if(prompt.namedDistribution)details.push("Choose distinct names from "+prompt.namedDistribution.names.join(", "));
  for(const [i,slot] of (prompt.dualTargets?.slots || []).entries()){
    const labels=slot.validIds.map(id=>prompt.cards?.find(c=>c.instanceId===id)?.cardId || id);
    details.push("Group "+(i+1)+" · "+slot.countMin+"–"+slot.countMax+" from "+labels.join(", "));
  }
  if(details.length){const rules=document.createElement("p");rules.textContent=details.join(" · ");area.append(rules);}
  const selected = new Set();
  const submit = document.createElement("button");
  const update=()=>{submit.disabled=selected.size<prompt.countMin || selected.size>prompt.countMax;};
  update();
  for (const id of prompt.validTargets) {
    const label = document.createElement("label"),
      input = document.createElement("input");
    input.type = "checkbox";
    input.onchange = () => {
      if (input.checked) selected.add(id);
      else selected.delete(id);
      update();
    };
    label.append(
      input,
      prompt.cards?.find((c) => c.instanceId === id)?.cardId || id,
    );
    area.append(label);
  }
  submit.textContent = "Confirm targets";
  submit.onclick = () =>
    move("act", {
      command: {
        type: "SELECT_TARGET",
        selectedInstanceIds: [...selected],
        promptId: obs.promptId,
      },
    });
  area.append(submit);
}
function pause() {
  running = false;
  watchGeneration++;
  el("auto").textContent = "Watch AI play";
}
async function move(action, payload, auto = false) {
  if (busy) return;
  if (!auto) pause();
  busy = true;
  try {
    if(action==="bot"){
      const mode=controller(obs.activePlayer).value;
      payload={...payload,...(["builtin","coached"].includes(mode)?{searchDifficulty:Number(searchLevels[seatNumber[obs.activePlayer]-1].value)}:{}),openHand:["open-hand","builtin","coached"].includes(mode),deckOrder:["deck-order","builtin","coached"].includes(mode),knownLife:["life-only","builtin","coached"].includes(mode),...(mode==="coached"?{observer:"gpt-6.2-astra"}:{})};
      if(obs.ruleset==="buddy")payload={...(mode==="coached"?{observer:"gpt-6.2-astra"}:{})};
    }
    if (action === "bot" && modelFor(obs.activePlayer)) {
      payload = {...payload, model:modelFor(obs.activePlayer)};
      el("checkpoint").textContent = "Saved · Move " + obs.revision + " · Waiting for " + controller(obs.activePlayer).selectedOptions[0].text;
    } else el("checkpoint").textContent = "Saving move…";
    obs = await request(action, { ...payload, revision: obs?.revision ?? null });
    if (action === "start") { aiPaused=false;feedback.clear();lastFeedbackView=obs;feedback.enqueue([{family:"ready",label:"Match lobby opened"}]); }
    render();
  } catch (e) {
    pause();
    if (e.status === 409) {
      try {
        const latest = await request("state");
        if (latest) {
          obs = latest;
          render();
        }
        el("status").textContent +=
          " · Refreshed after a move in another session.";
      } catch (reloadError) {
        el("status").textContent = reloadError.message;
      }
    } else {
      aiPaused = true;
      if (obs) render();
      el("status").textContent = e.message;
      if (!e.status) el("checkpoint").textContent = "Connection interrupted · Reconnect to check the last saved move.";
    }
  } finally {
    busy = false;
  }
}
let resumeWatch = false;
el("pause-ai").onclick = () => {
  if (!aiPaused) { resumeWatch = running; aiPaused = true; pause(); clearTimeout(aiTimer); render(); }
  else { aiPaused = false; render(); if (resumeWatch) el("auto").click(); }
};
el("step").onclick = () => move("bot", {});
el("forfeit").onclick = () => {
  pause();
  if (!busy && confirm(obs.ruleset==="buddy"?"Concede Buddy Battle for Team "+obs.activePlayer[0]+"?":"Concede this duel for " + obs.activePlayer + "?"))
    move("act", { command: { type: "CONCEDE" } });
};
el("send").onclick = () => {
  try {
    move("act", { command: JSON.parse(el("command").value) });
  } catch (e) {
    el("status").textContent = e.message;
  }
};
el("auto").onclick = async () => {
  if (running) return pause();
  aiPaused = false;
  running = true;
  const generation=++watchGeneration;
  el("auto").textContent = "Pause";
  while (running && generation===watchGeneration) {
    await move("bot", {}, true);
    if (running) await Promise.all([feedback.whenIdle(),new Promise(resolve=>setTimeout(resolve,500))]);
  }
};
const refreshDeckMenus=[];
let previousDeckMode;
function configure() {
  draftNeural();
  const mode=el("format").value,team=mode!=="1v1";
  const opening=el("opening-method");
  opening.disabled=mode==="store";
  opening.options[0].textContent=mode==="store"?"Coin flip at each table":"Coin flip";
  if(opening.disabled)opening.value="coin";
  model.querySelector('option[value=""]').textContent=mode==="2v2"?"Buddy Battle AI":"localopaienginev0";
  for(const c of controllers){
    for(const [value,label] of options){
      const opt=Array.from(c.options).find(o=>o.value===value);
      if(["fair-local","open-hand","deck-order","life-only"].includes(value)){
        opt.disabled=mode==="2v2";if(opt.disabled&&opt.selected)c.value="builtin";
      }
      if(value==="builtin"||value==="coached")opt.textContent=mode==="2v2"?(value==="builtin"?"Buddy Battle AI":"Buddy Battle AI + Astra observer (uses Codex)"):label;
    }
  }
  updateLevels();
  for (const id of ["seat3", "seat4"]) el(id).hidden = !team;
  el("round-label").hidden=mode!=="store";
  if(previousDeckMode!==mode){
    refreshDeckMenus.forEach(refresh=>refresh());
    previousDeckMode=mode;
  }
  el("seat1").textContent = team ? "Team A · Player 1" : "Player 1 deck";
  el("seat2").textContent = team ? "Team B · Player 1" : "Player 2 deck";
}
el("format").onchange = configure;
el("load-neural").onclick=()=>{
  el("format").value="1v1";
  for(const [index,id] of ["one","two"].entries()){
    const select=el("deck"+(index+1));
    const option=Array.from(select.options).find(o=>o.text.startsWith("Gol D. Roger · OP13-003"));
    if(option){select.value=option.value;select.onchange();}
    else {el(id).value=neuralSetup.deckText;el(id).oninput();}
  }
  configure();
  driver.value="custom";controllers[0].value="human";controllers[1].value=neuralName;
  updateLevels();
  localStorage.setItem("catalog-seat-control","custom");
  controllers.forEach((c,i)=>localStorage.setItem("table-controller-"+i,c.value));
};
el("deal").onclick = () => {
  const format = el("format").value;
  draftNeural();
  if(controllers.slice(0,format==="1v1"?2:4).some(c=>c.value===neuralName && c.selectedOptions[0].disabled)){
    el("status").textContent="Select the premade Gol D. Roger deck for both players, or change the neural controller.";
    return;
  }
  if (obs && !obs.winner && !confirm("Replace the current saved match?"))
    return;
  const team =
    format !== "1v1"
      ? {
          three: el("three").value,
          four: el("four").value,
          ruleset:format==="store"?"store":"buddy",
          ...(format==="store"?{round:el("round").valueAsNumber}:{}),
        }
      : {};
  move("start", {
    opener:el("opening-method").value,
    format:format==="store"?"2v2":format,
    controllers:controllers.slice(0,format==="1v1"?2:4).map(c=>c.value),
    one: el("one").value,
    two: el("two").value,
    ...team,
  });
};
el("resume").onclick = () => {

  render();
};
try {
  const presets = (await Promise.all(["/preloaded-decks.json","/archive-decks.json","/tournament-decks.json","/buddy-decks.json"].map(url=>fetch(url).then(r=>r.json())))).flat();
  for (const [idx, id] of ["one", "two", "three", "four"].entries()) {
    const select = el("deck" + (idx + 1));
    const filter=document.createElement("input");
    filter.type="search";filter.placeholder="Find leader, player or location";
    filter.setAttribute("aria-label","Search decks for player "+(idx+1));
    select.before(filter);
    const more=document.createElement("button");
    more.type="button"; more.textContent="Show more decks";select.after(more);
    let limit=100;
    function fill(query) {
      const terms=query.trim().toLowerCase().split(/\s+/);
      select.replaceChildren();
      more.hidden=true;
      for(const [index,p] of presets.entries()) {
        if((el("format").value==="2v2") !== (p.folder==="Buddy Battle"))continue;
        if(!terms.every(t=>(p.name+" "+p.folder+" "+p.leader).toLowerCase().includes(t))) continue;
        if(select.length===limit){more.hidden=false;break;}
        select.add(new Option(p.name+" · "+p.leader,String(index)));

      }
    }
    fill("");
    more.onclick=()=>{const selected=select.value;limit+=100;fill(filter.value);select.value=selected;};
    filter.oninput=()=>{
      limit=100;
      fill(filter.value);
      if(select.length) select.onchange();
      else {el(id).value="";portrait.hidden=true;}
    };
    select.selectedIndex = idx;
    const portrait = el("portrait" + (idx + 1));
    select.onchange = () => {
      const deck = presets[Number(select.value)];
      el(id).value = deck.text;
      portrait.src = "/thumbnails/" + deck.leader + ".webp";
      portrait.hidden = false;
      draftNeural();
    };
    el(id).oninput = () => {
      select.selectedIndex = -1;
      portrait.hidden = true;
      draftNeural();
    };
    select.onchange();
    refreshDeckMenus.push(()=>{filter.value="";limit=100;fill("");select.selectedIndex=Math.min(idx,select.length-1);select.onchange();});
  }
  const transferred = sessionStorage.getItem("catalog-player-one");
  const requested = new URLSearchParams(location.search).get("format");
  obs = await request("state");
  const mode =
    ["2v2","store","1v1"].includes(requested)
      ? requested
      : obs?.format==="2v2" && obs.ruleset!=="buddy"?"store":obs?.format || "1v1";
  el("format").value = mode;
  el("round").value = obs?.round || 1;
  configure();
  el("resume").hidden = !obs;
  if (transferred) {
    el("one").value = transferred;
    el("one").oninput();

    sessionStorage.removeItem("catalog-player-one");
  } else if (obs && mode === (obs.format==="2v2" && obs.ruleset!=="buddy"?"store":obs.format || "1v1")) {

    render();
  }
  el("deal").disabled = false;
} catch (e) {
  el("status").textContent = e.message;
}

window.addEventListener("offline", () => {
  pause(); clearTimeout(aiTimer);
  el("checkpoint").textContent = "Offline · The server keeps your last confirmed move.";
});
window.addEventListener("online", () => location.reload());
