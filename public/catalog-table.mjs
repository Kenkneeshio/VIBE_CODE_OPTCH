import { fieldCard, enableAudio, playCue } from "./field-card.mjs";
import { requestTable } from "./table-request.mjs";
const el = (id) => document.getElementById(id);
let obs,
  aiPaused = false, aiTimer,
  running = false,
  busy = false;
async function request(action, body) {
  const r = await requestTable(
    () =>
      fetch(
        "/api/catalog-match/" + action,
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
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
let soundOn=false,lastSoundRevision;
el("sound").onclick=async()=>{
  soundOn=!soundOn;
  if(soundOn) { await enableAudio();playCue("call"); }
  el("sound").setAttribute("aria-pressed",String(soundOn));el("sound").textContent=soundOn?"Sound on":"Sound off";
};
const model = el("ai-model");
model.value = localStorage.getItem("table-ai-model") || "";
model.onchange = () => {
  localStorage.setItem("table-ai-model", model.value);
  if (!model.value && el("driver").value === "codex") {
    el("driver").value = "all"; localStorage.setItem("catalog-seat-control","all");
  }
  if (model.value && el("driver").value !== "codex") {
    el("driver").value = "first";
    localStorage.setItem("catalog-seat-control", "first");
  }
  aiPaused = false;
  pause();
  if (obs) render();
};
function renderLobby() {
  const {seats, ready, leaders, startsAt} = obs.lobby;
  const computer = seat => el("driver").value === "codex" || el("driver").value === "first" && seat !== seats[0];
  el("driver-label").hidden = false;
  for(const id of ["scoreboard","match-history","step","auto","pause-ai","forfeit","debug"]) el(id).hidden=true;
  for(const id of ["board","actions","selection"]) el(id).replaceChildren();
  el("status").textContent = "";
  el("checkpoint").textContent = "Lobby saved";
  el("ready-message").textContent = startsAt ? "All players ready. Dealing shortly…" :
    "Confirm each seat to begin. AI seats prepare automatically.";
  el("ready-seats").replaceChildren(...seats.map((seat,i)=>{
    const button=document.createElement("button");
    button.textContent="Player #"+(i+1)+": "+leaders[seat]+" · "+(ready.includes(seat)?"Ready":computer(seat)?"AI preparing":"Accept ready");
    button.disabled=ready.includes(seat)||computer(seat);
    button.onclick=()=>move("ready",{seat});
    return button;
  }));
  if(aiPaused && seats.some(s=>computer(s)&&!ready.includes(s))) {
    const retry=document.createElement("button"); retry.textContent="Retry AI preparation";
    retry.onclick=()=>{aiPaused=false; render();}; el("ready-seats").append(retry); return;
  }
  const next=seats.find(s=>computer(s)&&!ready.includes(s));
  aiTimer=setTimeout(async()=>{
    if(el("setup").open) return;
    if(busy) return;
    if(next && (computer(seats[0]) || ready.includes(seats[0])) && !aiPaused) {
      el("ready-message").textContent=model.value ? "Researching the matchup and preparing "+leaders[next]+"…" : "Preparing "+leaders[next]+"…";
      await move("ready",{seat:next,model:model.value},true);
    } else {
      try { obs=await request("state"); render(); }
      catch { el("status").textContent="Connection interrupted. Reopen the match to resume."; }
    }
  },startsAt?Math.max(50,startsAt-Date.now()+40):800);
}
function render() {
  clearTimeout(aiTimer);
  el("waiting-room").hidden = !obs.lobby;
  if(obs.lobby) return renderLobby();
  const team = obs.format === "2v2";
  const computer = el("driver").value === "codex" ||
    el("driver").value === "first" && obs.activePlayer !== (team ? "A1" : "p1");
  el("driver-label").hidden = !!obs.winner;
  el("resume").hidden = true;
  el("scoreboard").hidden = !team;
  if (team) {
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
  el("status").textContent = obs.winner
    ? "Winner · " + obs.winner
    : (team ? "Table " + obs.activeTable + " · " : "") +
      "Turn " +
      obs.turn +
      " · " +
      (obs.turnPlayer === obs.activePlayer ? obs.self : obs.opponent).leader.name +
      " (" + obs.turnPlayer + ") · " + pretty(obs.turnPhase) +
      (obs.battleStep ? " · " + pretty(obs.battleStep) : "") +
      (obs.activePlayer !== obs.turnPlayer ? " · " + obs.activePlayer + " responding" : "");
  const promptKind=obs.prompt?.effectDescription;
  if(promptKind==="PREGAME_FIRST_OR_SECOND")
    el("status").textContent=(["p1","A1","A2"].includes(obs.activePlayer)?"Heads":"Tails")+" · "+obs.self.leader.name+" ("+obs.activePlayer+") won the coin flip. Choose who goes first.";
  if(promptKind==="PREGAME_MULLIGAN")
    el("status").textContent=obs.self.leader.name+" ("+obs.activePlayer+") · Keep your opening hand or mulligan all five cards once.";
  if(lastSoundRevision!==obs.revision && soundOn) {
    const action=obs.log?.at(-1)?.action;
    if(promptKind==="PREGAME_FIRST_OR_SECOND") playCue("coin");
    else if(action==="DECLARE_ATTACK") playCue("attack");
    else if(action==="PLAY_CARD" || promptKind==="PREGAME_MULLIGAN") playCue("deal");
  }
  lastSoundRevision=obs.revision;
  el("checkpoint").textContent = "Saved · Move " + obs.revision + (obs.winner ? " · Match complete" :
    computer ? " · " + (aiPaused ? "AI paused" : model.selectedOptions[0].text + " to act") :
    " · Choose an action for " + obs.activePlayer);
  el("match-history").hidden = false;
  const events = (obs.log || []).slice().reverse().map(e => {
    const li = document.createElement("li");
    li.textContent = (e.table ? "Table " + e.table + " · " : "") + "Turn " + e.turn + " · " + e.player + " · " + pretty(e.action);
    return li;
  });
  el("match-events").replaceChildren(...(events.length ? events : ["Match dealt."]));
  el("board").replaceChildren(
    ...[obs.self, obs.opponent].map((p) => {
      const row = document.createElement("section"),
        title = document.createElement("h2");
      row.classList.toggle("turn-owner", !obs.winner && (p === obs.self) === (obs.activePlayer === obs.turnPlayer));
      const leftSeat = ["p1","A1","A2"].includes(obs.activePlayer) === (p === obs.self);
      const number = (team ? 2*(obs.activeTable-1) : 0) + (leftSeat ? 1 : 2);
      title.textContent = "Player #" + number + ": " + p.leader.name;
      const costArea = document.createElement("div");
      costArea.className = "cost-summary";
      costArea.textContent = "Cost Area · " + p.activeDon + " active DON!! · " + p.restedDon + " rested";
      row.append(title,costArea);
      const zones = document.createElement("p");
      zones.textContent = [
        p.deckCount + " Deck",
        p.handCount + " Hand",
        p.trash.length + " Trash",
        p.donDeckCount + " DON!! Deck",
        p.lifeCount + " Life",
      ].join(" · ");
      row.append(zones);
      const field=document.createElement("div");
      field.className="field-cards";
      field.append(fieldCard(p.leader,"Leader"),...p.board.map(c=>fieldCard(c,"Character")));
      if(p.stage) field.append(fieldCard(p.stage,"Stage"));
      row.append(field);
      for (const [label, cards] of [
        ["Hand", computer ? undefined : p.hand],
        ["Trash", p.trash],
        ["Face-up Life", p.faceUpLife],
      ]) {
        if (!cards?.length) continue;
        const zone = document.createElement("details"),
          heading = document.createElement("summary");
        heading.textContent = label + " (" + cards.length + ")";
        if(label==="Hand" && obs.prompt?.effectDescription==="PREGAME_MULLIGAN") zone.open=true;
        zone.append(
          heading,
          ...cards.map((c) => {
            const entry = document.createElement("p");
            const stats = c.position
              ? " · Position " + c.position
              : c.counter !== undefined
                ? " · " + c.cost + " cost · +" + c.counter + " Counter"
                : "";
            entry.textContent =
              c.name +
              " · " +
              c.cardNumber +
              stats +
              (c.effect ? " · " + c.effect : "") +
              (c.trigger ? " · " + c.trigger : "");
            const thumb=new Image(40,56);
            thumb.src="/thumbnails/"+c.cardNumber+".webp";thumb.alt=c.name;thumb.loading="lazy";
            entry.prepend(thumb);entry.className="zone-entry";return entry;
          }),
        );
        row.append(zone);
      }
      return row;
    }),
  );
  el("actions").replaceChildren(
    ...(computer ? [] : obs.legalActions).map((a) => {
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
  el("debug").hidden = computer;
  el("prompt").textContent = JSON.stringify(
    obs.prompt || obs.legalActions,
    null,
    2,
  );
  el("pause-ai").hidden = !!obs.winner;
  el("pause-ai").textContent = aiPaused ? "Resume AI" : "Pause AI";
  if (obs.winner) pause();
  else if (computer && !aiPaused && !running && !el("setup").open)
    aiTimer = setTimeout(() => move("bot", {}, true), 240);
}
function selection() {
  const area = el("selection");
  area.replaceChildren();
  const prompt = obs.prompt;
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
      check.disabled = !(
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
            destination.value || (prompt.canSendToBottom ? "bottom" : "top"),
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
  const selected = new Set();
  for (const id of prompt.validTargets) {
    const label = document.createElement("label"),
      input = document.createElement("input");
    input.type = "checkbox";
    input.onchange = () => {
      if (input.checked) selected.add(id);
      else selected.delete(id);
    };
    label.append(
      input,
      prompt.cards?.find((c) => c.instanceId === id)?.cardId || id,
    );
    area.append(label);
  }
  const submit = document.createElement("button");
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
  el("auto").textContent = "Watch AI play";
}
async function move(action, payload, auto = false) {
  if (busy) return;
  if (!auto) pause();
  busy = true;
  try {
    if (action === "bot" && model.value) {
      payload = {...payload, model:model.value};
      el("checkpoint").textContent = "Saved · Move " + obs.revision + " · Waiting for " + model.selectedOptions[0].text;
    } else el("checkpoint").textContent = "Saving move…";
    obs = await request(action, { ...payload, revision: obs?.revision ?? null });
    if (action === "start") { aiPaused=false; el("setup").open = false; }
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
el("driver").value =
  localStorage.getItem("catalog-seat-control") || "all";
function selectCodexDefault() {
  if (el("driver").value === "codex" && !model.value) {
    model.value = "gpt-6-astra";
    localStorage.setItem("table-ai-model", model.value);
  }
}
selectCodexDefault();
el("driver").onchange = () => {
  selectCodexDefault();
  aiPaused = false;
  localStorage.setItem("catalog-seat-control", el("driver").value);
  pause();
  if(obs) render();
};
el("forfeit").onclick = () => {
  pause();
  if (!busy && confirm("Concede this duel for " + obs.activePlayer + "?"))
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
  el("auto").textContent = "Pause";
  while (running) {
    await move("bot", {}, true);
    if (running) await new Promise((r) => setTimeout(r, 500));
  }
};
function configure() {
  const team = el("format").value === "2v2";
  for (const id of ["seat3", "seat4", "round-label"]) el(id).hidden = !team;
  el("seat1").textContent = team ? "Team A · Player 1" : "Player 1 deck";
  el("seat2").textContent = team ? "Team B · Player 1" : "Player 2 deck";
}
el("format").onchange = configure;
el("deal").onclick = () => {
  const format = el("format").value;
  if (obs && !obs.winner && !confirm("Replace the current saved match?"))
    return;
  const team =
    format === "2v2"
      ? {
          three: el("three").value,
          four: el("four").value,
          round: el("round").valueAsNumber,
        }
      : {};
  move("start", {
    format,
    one: el("one").value,
    two: el("two").value,
    ...team,
  });
};
el("resume").onclick = () => {
  el("setup").open = false;
  render();
};
el("setup").ontoggle = () => {
  if (el("setup").open) {
    pause();
    clearTimeout(aiTimer);
  } else if (obs) render();
};
try {
  const presets = (await Promise.all(["/preloaded-decks.json","/archive-decks.json"].map(url=>fetch(url).then(r=>r.json())))).flat();
  for (const [idx, id] of ["one", "two", "three", "four"].entries()) {
    const select = el("deck" + (idx + 1));
    for (const p of presets)
      select.add(new Option(p.name + " · " + p.leader, p.leader));
    select.selectedIndex = idx;
    const portrait = el("portrait" + (idx + 1));
    select.onchange = () => {
      const deck = presets[select.selectedIndex];
      el(id).value = deck.text;
      portrait.src = "/thumbnails/" + deck.leader + ".webp";
      portrait.hidden = false;
    };
    el(id).oninput = () => {
      select.selectedIndex = -1;
      portrait.hidden = true;
    };
    select.onchange();
  }
  const transferred = sessionStorage.getItem("catalog-player-one");
  const requested = new URLSearchParams(location.search).get("format");
  obs = await request("state");
  const mode =
    requested === "2v2" || requested === "1v1"
      ? requested
      : obs?.format || "1v1";
  el("format").value = mode;
  el("round").value = obs?.round || 1;
  configure();
  el("resume").hidden = !obs;
  if (transferred) {
    el("one").value = transferred;
    el("one").oninput();
    el("one").closest("details").open = true;
    sessionStorage.removeItem("catalog-player-one");
  } else if (obs && mode === (obs.format || "1v1")) {
    el("setup").open = false;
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
