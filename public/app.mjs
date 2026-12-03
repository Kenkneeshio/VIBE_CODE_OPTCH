import {createMoveFeedback} from "./benchmark-tables/move-assets/move-feedback.mjs";
import {acceptedCues,commandCue} from "./benchmark-tables/move-assets/move-cues.mjs";
import {actor, aiName, createGame, stepBots, view} from "./engine.mjs";
import {saveExhibition,syncRecordings} from "./browser-recordings.mjs";
window.addEventListener("online",syncRecordings);
void syncRecordings();
import { openDeckBox } from "./decks.mjs";
import { cardFace, cardStatus, effectStatus } from "./field-card.mjs";
const $ = (s) => document.querySelector(s);
const screen = $("#screen"),
  dialog = $("#dialog"),
  db = $("#dialog-body");
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const feedback=createMoveFeedback($("#practice-feedback"),$("#practice-sound"),$("#practice-volume"));
let setup,
  state,
  leader = "ST01-001",
  page = "",
  busy = false,
  librarySerial = 0;
let term = "",
  kind = "",
  offset = 0,
  noticeTimer;
const seats = 2;
const opponents = ["random"];
screen.addEventListener("change", e => {
  if (e.target.matches("[data-opponent]")) opponents[Number(e.target.dataset.opponent)] = e.target.value;
});
let chosenDeck = null;
const card = (id) =>
  setup.cards[id] ?? { ...setup.cards[id.replace(/AA\d*$/, "")], id };
const art = (id) => "/art/" + encodeURIComponent(id) + ".webp";
const galleryArt = (id) => "/thumbnails/" + encodeURIComponent(id) + ".webp";
const img = (id, alt = "", other = false) =>
  `<img loading="lazy" src="${esc(other ? galleryArt(id) : art(id))}" alt="${esc(alt)}">`;
const button = (label, act, attrs = "", cls = "") =>
  `<button class="${cls}" data-act="${act}" ${attrs}>${esc(label)}</button>`;
function show(html) {
  db.innerHTML = html;
  if (!dialog.open) dialog.showModal();
}
function notice(message) {
  $("#notice").textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("#notice").textContent = ""), 5500);
}
async function request(path, data) {
  const r = await fetch(
    "/api/" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-OP-Client":"browser" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const v = await r.json();
  if (!r.ok) {
    const e = new Error(v.error || "Request failed");
    e.status = r.status;
    throw e;
  }
  return v;
}
function refreshAccount() {
  $("#account").textContent = state.email ? "Account" : "Sign in";
}
let exhibition = null, playing = false, tick;
function pauseExhibition() {
  playing = false;
  clearTimeout(tick);
}
let frames = [], frameMoves=[], frame = 0;
function prepareExhibition() {
  pauseExhibition();
  const seed=crypto.getRandomValues(new Uint32Array(1))[0];
  const game = createGame(seats, leader, setup.cards, setup.decks, null, opponents.slice(0,seats-1),seed);
  const moves=[];frameMoves=[];feedback.clear();
  game.players.forEach((p,i) => p.name = aiName(card(p.leader.card).name,i+1));
  const complete = [view(game, setup.cards)];
  // view includes nested arrays owned by the engine. Freeze each moment by copying it.
  complete[0] = structuredClone(complete[0]);
  while (game.phase !== "finished" && complete.length < 2500) {
    const seat="p"+(actor(game)+1);
    const command=stepBots(game,setup.cards);
    moves.push({seat,action:command.type});frameMoves.push({seat,command});
    complete.push(structuredClone(view(game, setup.cards)));
  }
  if (game.phase !== "finished") {
    notice("This simulation did not finish. Start another match.");
    return false;
  }
  void saveExhibition({format:"starter-exhibition",game:crypto.getRandomValues(new Uint32Array(4)).join("-"),
    seed,p1:leader,p2:opponents[0],winner:"p"+(game.winner+1),moves}).catch(()=>notice("Could not save exhibition recording on this device."));
  frames = complete;
  frame = 0;
  exhibition = frames[0];
  playing = true;
  viewedOpponent = 1;
  tick = setTimeout(advanceExhibition, 750);
  return true;
}
function advanceExhibition() {
  if (page !== "watch" || frame >= frames.length-1) return pauseExhibition();
  exhibition = frames[++frame];
  if (frame === frames.length-1) pauseExhibition();
  board();
  const {command,seat}=frameMoves[frame-1];
  feedback.enqueue(acceptedCues(command,frames[frame-1],exhibition,seat));
  if (playing) tick = setTimeout(advanceExhibition, 750);
}
function displayedGame() {
  return page === "watch" ? exhibition : state.game;
}
function route() {
  const nextPage=location.hash.slice(1) || "table";
  if(nextPage!==page) feedback.clear();
  page=nextPage;
  if (page === "watch" && !exhibition && !prepareExhibition()) page = "table";
  if (page !== "watch") pauseExhibition();
  if (!["watch","table", "match", "library", "guide", "decks"].includes(page))
    page = "table";
  document
    .querySelectorAll("nav a")
    .forEach((a) =>
      a.setAttribute(
        "aria-current",
        a.hash === "#" + (page === "match" ? "table" : page) ? "page" : "false",
      ),
    );
  refreshAccount();
  if (page === "decks")
    return openDeckBox({
      screen,
      request,
      esc,
      notice,
      email: state.email,
      signIn: () => account(),
      choose: (d) => {
        chosenDeck = d;
        leader = d.leader;
        navigate("table");
      },
      changed: (id) => {
        if (chosenDeck?.id === id) chosenDeck = null;
      },
    });
  if (page === "library") return library();
  if (page === "guide") return location.replace("/formats.html");
  if (page === "watch" && exhibition) {board();if(frame===0) feedback.enqueue([commandCue("start")]);return;}
  if (page === "match" && state.game) return board();
  lobby();
}
function navigate(hash) {
  if (location.hash === "#" + hash) route();
  else location.hash = hash;
}
function lobby() {
  const d = setup.decks[leader],
    c = card(leader),
    resume = state.game && state.game.phase !== "finished";
  screen.innerHTML = `<section class="hero chart"><div class="hero-copy"><div class="eyebrow gold">One Piece Card Game</div><h1>Practice table<span>.</span></h1><p>Play a starter duel against AI or team up in four-player Buddy Battle.</p></div>
    <div class="fan" aria-hidden="true">${img("OP01-001")}${img("ST01-001")}${img("OP01-025")}</div></section>
    <div class="lobby-grid"><section><div class="section-title"><h2>Choose your Leader</h2></div>
    <div class="captains">${Object.values(setup.decks)
      .map(
        (
          d,
        ) => `<button data-act="captain" data-id="${d.leader}" class="captain ${d.leader === leader ? "chosen" : ""}" aria-pressed="${d.leader === leader}">
    <div class="portrait">${img(d.leader)}</div><div><small>${d.leader} · Red Leader</small><h3>${esc(card(d.leader).name)}</h3><span>${esc(d.name)}</span></div><i aria-hidden="true">${d.leader === leader ? "✓" : ""}</i></button>`,
      )
      .join("")}</div>
    <div class="ability"><span class="eyebrow">Leader effect</span><p>${esc(c.effect)}</p></div></section>
    <section class="config"><div class="eyebrow">Match setup</div><h2>1v1 starter duel</h2>
    <p><a href="/catalog-table.html?format=1v1">1v1 with any deck</a> · <a href="/catalog-table.html?format=2v2">Set up Buddy Battle</a></p>
    <p><a href="/formats.html#duel">1v1 manual</a> · <a href="/formats.html#team">2v2 manual</a></p>
    ${state.retiredFormat ? "<p>Your previous free-for-all used a retired format. Choose a new match to play.</p>" : ""}
    <div class="ai-options">${opponents.slice(0,seats-1).map((choice,i)=>`<label>AI seat ${i+2}<select data-opponent="${i}">${[["random","Random deck"],...Object.entries(setup.decks).map(([id,d])=>[id,card(id).name+" · "+d.name])].map(([id,label])=>`<option value="${esc(id)}" ${id===choice?"selected":""}>${esc(label)}</option>`).join("")}</select></label>`).join("")}</div>
    <div class="summary-line"><span>Opponents</span><strong>${seats - 1} AI</strong></div><div class="summary-line"><span>Deck</span><strong>${esc(chosenDeck?.name ?? d.name)}</strong></div><p><a href="#decks">Choose a saved deck</a></p>
    ${button("Watch full AI match","exhibition","","primary wide")}
    ${button(resume ? "Resume match" : "Start match", resume ? "resume" : "new", "", "primary wide")}${resume ? button("Start a new match", "new", "", "subtle wide") : ""}</section></div>`;
}
function practiceCard(id) {
  const c = card(id);
  const printedCost = c.kind === "LEADER" || c.printedStats?.cost === "" ? null : c.cost;
  const printedPower = ["LEADER", "CHARACTER"].includes(c.kind) && c.printedStats?.power !== "" ? c.power : null;
  return { ...c, cardNumber: id, printedCost, printedPower };
}
function unitButton(u, i) {
  const game = displayedGame(), player = game.players[i];
  const current = { ...practiceCard(u.card), ...u, statuses: [] };
  const labels = [];
  if (game.battle?.from === u.uid) labels.push("Attacking");
  if (game.battle?.to === u.uid) labels.push("Defending");
  if (game.phase === "main" && game.turn === i && u.canAttack) labels.push("Can attack");
  if (game.phase === "block" && game.battle.defender === i && u.canBlock) labels.push("Can block");
  if (game.battle?.to === u.uid && game.battle.counter) {
    current.power += game.battle.counter;
    current.statuses.push({ effects: ["Counter +" + game.battle.counter], duration: "This battle" });
  }
  if (player.leader.uid === u.uid) current.used = player.usedLeader;
  return `<button class="unit ${u.rested ? "rested" : ""}" data-act="unit" data-seat="${i}" data-cue-unit="${esc(u.uid)}" data-uid="${esc(u.uid)}">
    ${cardFace(current).outerHTML}<span class="op-practice-caption"><b>${esc(current.name)}</b>${cardStatus(current, labels).outerHTML}${effectStatus(current).outerHTML}</span></button>`;
}
function handButton(id, index) {
  const c = practiceCard(id);
  return `<button class="handcard" data-act="hand" data-index="${index}">${cardFace(c).outerHTML}<b>${esc(c.name)}</b>${c.counter ? "<small>Counter +" + esc(c.counter) + "</small>" : ""}</button>`;
}
let viewedOpponent = 1;
function playmat(p, seat) {
  const zone = (key, label, contents) => {
    const back = key==="don" ? "don" : ["deck","life"].includes(key) ? "regular" : null;
    const icon = back && Number(contents)>0 ? '<img class="pile-back" src="/benchmark-tables/move-assets/backs/'+back+'.webp" alt="">' : "";
    return `<div class="field-zone mat-${key}" data-cue-zone="${key}"><div>${icon}${contents}</div><small>${label}</small></div>`;
  };
  const slots = Array.from({length: 5}, (_, i) => p.field[i]
    ? unitButton(p.field[i], seat, seat === 0)
    : '<span class="empty-slot" aria-label="Empty Character slot"></span>');
  return `<div class="playmat" data-cue-seat="p${seat+1}">
    ${zone("life","Life",p.life)}
    ${zone("characters","Character Area",slots.join(""))}

    ${zone("leader","Leader",unitButton(p.leader,seat,seat===0))}
    ${zone("stage","Stage",'<span class="empty-slot" aria-label="Empty Stage slot"></span>')}
    ${zone("deck","Deck",p.deck)}
    ${zone("don","DON!! Deck",10-p.total)}
    ${zone("cost","Cost Area",p.ready+" active · "+p.restedDon+" rested")}
    ${zone("trash","Trash",p.trash.length ? button(p.trash.length+" cards","trash",`data-seat="${seat}"`,"outline") : "0")}
  </div>`;
}
// Match coordinates stay consistent as the browser resizes or a phone rotates.
function fitMatch() {
  const table = screen.querySelector(".match-table");
  if (!table) return;
  const scale = Math.min(screen.clientWidth / 1280, screen.clientHeight / 720);
  table.style.transform = `translate(-50%, -50%) scale(${scale})`;
}
new ResizeObserver(fitMatch).observe(screen);
function board() {
  const g = displayedGame(),
    p = g.players[0],
    b = g.battle,
    finished = g.phase === "finished";
  let prompt =
    "Select a hand card to play it, or a friendly card to attach DON!! or attack.";
  if (g.phase === "opening")
    prompt = "Keep your opening five or shuffle them back and draw five once.";
  if (b && page !== "watch") {
    const attacker = [
      g.players[g.turn].leader,
      ...g.players[g.turn].field,
    ].find((u) => u.uid === b.from);
    const target = [p.leader, ...p.field].find((u) => u.uid === b.to);
    prompt = `${g.players[g.turn].name} attacks your ${card(target.card).name} for ${attacker.power}. Your defense is ${target.power + b.counter}. ${g.phase === "block" ? "Choose a Blocker or pass." : "Discard counters from your hand or resolve the battle."}`;
  }
  if (page === "watch") prompt = g.log.at(-1);
  if (finished)
    prompt =
      (g.forfeited ? "You forfeited." : g.winner === 0 && page !== "watch" ? "You win!" : g.players[g.winner].name + " wins!") +
      " The match is complete.";
  viewedOpponent = Math.min(viewedOpponent, g.players.length - 1);
  screen.innerHTML = `<div class="match-table"><div class="board-head"><div><div class="eyebrow">${finished ? "Match complete" : g.phase === "opening" ? "Setup" : "Turn " + g.players.reduce((n,seat)=>n+seat.turns,0) + " · " + esc(g.players[g.turn].name)}</div><h1 class="phase-now">${({opening:"Opening hand",main:"Main phase",block:"Main phase · Block step",counter:"Main phase · Counter step",finished:"Match complete"})[g.phase]}</h1></div>
    <div class="practice-seats"><span>First player · #1 ${esc(card(p.leader.card).name)}</span>${finished ? "" : "<span>Decision with · #" + (actor(g) + 1) + " " + esc(card(g.players[actor(g)].leader.card).name) + "</span>"}</div>
    <div>${finished || page === "watch"?"":button("Forfeit","askforfeit","","outline")}</div></div><aside class="practice-history"><strong>Match log</strong><ol>${g.log.slice().reverse().map(line=>"<li>"+esc(line)+"</li>").join("")}</ol></aside>${g.players.length>2 ? '<div class="opponent-picker">'+g.players.slice(1).map((r,i)=>button(r.name,"viewOpponent",`data-seat="${i+1}" aria-pressed="${viewedOpponent===i+1}"`,"outline")).join("")+'</div>' : ""}<div class="opponents">${g.players
      .slice(1)
      .map(
        (
          s,
          j,
        ) => `<section ${j+1===viewedOpponent?"":"hidden"} class="enemy ${!finished && g.turn===j+1?"turn-owner":""} ${s.out ? "out" : ""}"><div class="enemy-title"><h3>Player #${j+2}: ${esc(card(s.leader.card).name)}</h3><span>${s.out ? "Eliminated" : s.life + " life · " + s.hand + " hand"}${s.hand>0?'<img class="pile-back" alt="" src="/benchmark-tables/move-assets/backs/regular.webp">':""}</span></div>
    ${playmat(s,j+1)}</section>`,
      )
      .join("")}</div>
    <div class="prompt" data-phase="${esc(g.phase)}" role="status"><span>${esc(prompt)}</span><div>${
      page === "watch"
        ? button("Previous","prevAI",frame===0?"disabled":"","outline") +
          button(finished?"Replay":playing?"Pause":"Play","toggleAI","","primary") +
          button("Next","stepAI",finished?"disabled":"","outline")
        : finished ? button("Back to setup", "setup", "", "primary") : g.phase === "opening"
          ? button("Mulligan", "redraw", "", "outline") +
            button("Keep hand", "keep", "", "primary")
          : g.phase === "block"
            ? button("No Blocker", "pass", "", "primary")
            : g.phase === "counter"
              ? button("Resolve battle", "resolve", "", "primary")
              : button("End turn", "end", "", "primary")
    }</div></div>
    <section class="own ${!finished && g.turn===0?"turn-owner":""}"><div class="section-title"><h2>Player #1: ${esc(card(p.leader.card).name)}</h2><div class="stats"><b>${p.life} life</b><span>${p.ready}/${p.total} active DON!!</span><span>${p.deck} deck</span><span>${p.trash.length} trash</span></div></div>
    ${playmat(p,0)}</section>
    <div class="section-title"><h2>${page==="watch"?esc(p.name)+" hand":"Your hand"} <small>${p.hand.length}</small></h2></div><div class="hand">${p.hand.map(handButton).join("")}</div></div>`;
  fitMatch();
}
function detail(c, actions = "") {
  show(`<div class="detail"><div class="detail-art">${img(c.id, c.name)}</div><div><div class="eyebrow">${esc(c.id)} · ${esc(c.kind)}</div><h2>${esc(c.name)}</h2><p>${esc([c.color, c.traits].filter(Boolean).join(" · "))}</p>
  <p>${[c.kind === "LEADER" ? c.life + " life" : c.cost + " cost", c.power ? c.power + " power" : "", c.counter ? c.counter + " counter" : ""].filter(Boolean).join(" · ")}</p>
  <p>${esc(c.effect || "No printed effect.")}</p>${c.trigger ? `<p>${esc(c.trigger)}</p>` : ""}<div class="actions">${actions}</div>
  <section aria-label="Simulator rules coverage" class="card-audit"><h3>Simulator rules coverage</h3><div role="status">Loading coverage…</div></section></div></div>`);
  const target = db.querySelector(".card-audit [role=status]");
  const labels = {
    "explicit-source-text":"Source text matched",
    "header-candidate":"Matched by keyword or timing",
    "operation-candidate":"Matched by operation",
    "event-candidate":"Matched by game event",
    "reviewed-program-link":"Reviewed instruction link",
    "review-finding":"Rules review finding",
    "rule-candidate":"Matched by rule type",
    "continuation-candidate":"Possible continuation",
    "missing-or-invalid-schema":"Missing engine definition",
    "needs-review":"Needs rules review",
  };
  request("card-effects?id=" + encodeURIComponent(c.id)).then(row => {
    const term = value => typeof value === "string" ? value.toLowerCase().replaceAll("_"," ") : "";
    const clauses = row.clauses.map(clause => {
      const programs = [...new Set([...clause.programPaths,...(clause.alsoRuleCandidates ?? [])])].map(path => row.programs[path]);
      const terms = new Set();
      for (const p of programs) {
        const timing = p.trigger?.keyword || p.trigger?.event || p.replaces?.event || p.category || p.type;
        if (timing) terms.add(term(timing));
        for (const a of [...(p.actions ?? []),...(p.modifiers ?? []),...(p.replacement_actions ?? [])]) {
          if (a.type) terms.add([term(a.type),term(a.target?.type)].filter(Boolean).join(" · "));
        }
      }
      const termsText = [...terms].filter(Boolean).join(" / ");
      return `<li><strong>${esc(labels[clause.evidence] || clause.evidence)}</strong> · ${esc(clause.text)}${termsText ? "<p>Engine terms · " + esc(termsText) + "</p>" : ""}${clause.reviewNote ? "<p>" + esc(clause.reviewNote) + "</p>" : ""}</li>`;
    });
    target.innerHTML = `<p>1v1 · ${row.catalogHold ? "On hold · "+esc(row.catalogHold) : "Available"}<br>Buddy Battle · ${row.buddySupported ? "Available" : "Outside the supported card pool"}</p>` +
      (clauses.length ? `<ul>${clauses.join("")}</ul>` + (row.behaviorFixture ? "<p>Tested position · " + esc(row.behaviorFixture.scope) + "</p>" : "")
        : "<p>1v1 · No printed ability or Life Trigger.</p>") +
      '<a href="/card-effect-audit.json.gz" download>Download the full rules audit</a>';
  }).catch(error => { target.textContent = error.message; });
}
function showUnit(i, uid) {
  const g = displayedGame(),
    p = g.players[i],
    u = [p.leader, ...p.field].find((v) => v.uid === uid);
  if (page==="watch") return detail(card(u.card));
  let actions = "";
  if (i === 0 && g.phase === "main") {
    if (p.ready)
      actions += button(
        "Give 1 DON!!",
        "attach",
        `data-uid="${uid}"`,
        "outline",
      );
    if (p.canUseRestedDon && p.restedDon)
      actions += button(
        "Leader effect · give rested DON!!",
        "leader",
        `data-uid="${uid}"`,
        "outline",
      );
    if (u === p.leader && p.canUseRestedDon)
      actions += button("Leader effect · give 0 DON!!", "zero", "", "subtle");
    if (u.canAttack)
      actions += button(
        "Choose attack target",
        "targets",
        `data-uid="${uid}"`,
        "primary",
      );
  }
  if (i === 0 && g.phase === "block" && u.canBlock)
    actions += button("Block attack", "block", `data-uid="${uid}"`, "primary");
  detail(card(u.card), actions);
}
function hand(index) {
  const g = displayedGame(),
    p = g.players[0],
    c = card(p.hand[index]);
  if (page==="watch") return detail(c);
  let actions = "";
  if (g.phase === "main" && c.cost <= p.ready)
    actions = button(
      "Play for " + c.cost + " DON!!",
      p.field.length === 5 ? "replace" : "play",
      `data-index="${index}"`,
      "primary",
    );
  if (g.phase === "counter" && c.counter > 0)
    actions = button(
      "Counter +" + c.counter,
      "counter",
      `data-index="${index}"`,
      "primary",
    );
  detail(c, actions);
}
function targets(uid) {
  const list = state.game.players.flatMap((p, i) =>
    i && !p.out
      ? [p.leader, ...p.field.filter((u) => u.rested)].map((u) =>
          button(
            p.name + " · " + card(u.card).name + " · " + u.power,
            "attack",
            `data-from="${uid}" data-seat="${i}" data-to="${u.uid}"`,
            "outline",
          ),
        )
      : [],
  );
  show(
    '<h2>Choose attack target</h2><div class="choices">' +
      list.join("") +
      "</div>",
  );
}
async function mutate(type, params = {}) {
  if (busy) return;
  busy = true;
  screen.inert = true;
  db.inert = true;
  try {
    state = await request(type === "new" ? "new" : "move", {
      ...params,
      type,
      revision: state.revision,
    });
    dialog.close();
    if(page!=="match"){location.hash="match";route();}else board();
    feedback.enqueue(state.moveCues || [commandCue(type==="new"?"start":type,{actor:"p1"})]);
  } catch (e) {
    if (e.status === 409) {
      state = await request("state");
      dialog.close();
      route();
    }
    notice(e.message);
  } finally {
    busy = false;
    screen.inert = false;
    db.inert = false;
  }
}
function library() {
  screen.innerHTML = `<div class="pagehead"><div class="eyebrow">Card database</div><h1>Card library</h1><p>Explore ${setup.count.toLocaleString()} cards from the English catalog.</p></div>
  <div class="filters"><label>Search<input id="search" placeholder="Card name, number, or color" value="${esc(term)}"></label><label>Card type<select id="kind">${["", "LEADER", "CHARACTER", "EVENT", "STAGE"].map((k) => `<option value="${k}" ${kind === k ? "selected" : ""}>${k || "All types"}</option>`).join("")}</select></label></div><div id="results"></div>`;
  let timer;
  $("#search").oninput = (e) => {
    term = e.target.value;
    offset = 0;
    ++librarySerial;
    $("#results").textContent = "Searching…";
    clearTimeout(timer);
    timer = setTimeout(results, 170);
  };
  $("#kind").onchange = (e) => {
    kind = e.target.value;
    offset = 0;
    results();
  };
  results();
}
let resultsById = {};
async function results() {
  if (page !== "library") return;
  const id = ++librarySerial;
  try {
    const v = await request(
      "cards?" + new URLSearchParams({ q: term, kind, offset }),
    );
    if (page !== "library" || id !== librarySerial) return;
    resultsById = Object.fromEntries(v.items.map((c) => [c.id, c]));
    $("#results").innerHTML =
      `<div class="section-title"><span>${v.total ? offset + 1 + "–" + (offset + v.items.length) + " of " + v.total.toLocaleString() : "No matching cards"}</span><div>${offset ? button("Previous", "prev", "", "outline") : ""} ${offset + 24 < v.total ? button("Next", "next", "", "outline") : ""}</div></div>
    <div class="catalog">${v.items.map((c) => `<button class="handcard" data-act="inspect" data-id="${esc(c.id)}">${img(c.id, c.name, true)}<small>${esc(c.id)} · ${esc(c.kind)}</small><b>${esc(c.name)}</b></button>`).join("")}</div>`;
  } catch (e) {
    notice(e.message);
  }
}
function account(register = false) {
  if (state.email)
    return show(
      '<div class="eyebrow">Account</div><h2>Your account</h2><p>' +
        esc(state.email) +
        "</p><p>Your current match is saved with this account.</p>" +
        button("Sign out", "logout", "", "outline"),
    );
  show(`<div class="eyebrow">Player account</div><h2>${register ? "Create account" : "Sign in"}</h2><p>${register ? "Save your practice match with your email and password." : "Return to your saved table."}</p>
  <form id="auth"><label>Email<input type="email" name="email" required autocomplete="email" maxlength="254"></label>
  <label>Password<input type="password" name="password" minlength="8" maxlength="128" required autocomplete="${register ? "new-password" : "current-password"}"></label><p id="auth-error" role="alert"></p>
  <button class="primary wide">${register ? "Create account" : "Sign in"}</button></form>${button(register ? "Already registered? Sign in" : "Create an account", register ? "signin" : "register", "", "subtle wide")}`);
  $("#auth").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    if (f.inert) return;
    f.inert = true;
    try {
      state = await request(
        register ? "register" : "login",
        Object.fromEntries(new FormData(f)),
      );
      dialog.close();
      route();
      notice("Signed in.");
    } catch (err) {
      $("#auth-error").textContent = err.message;
    } finally {
      f.inert = false;
    }
  };
}
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || busy) return;
  const { act, id } = el.dataset,
    n = (key) => Number(el.dataset[key]),
    uid = n("uid"),
    index = n("index");
  switch (act) {
    case "exhibition":
      if (prepareExhibition()) navigate("watch");
      break;
    case "prevAI":
      pauseExhibition();
      feedback.clear();frame=Math.max(0,frame-1);exhibition=frames[frame];
      board();
      break;
    case "toggleAI":
      if (frame === frames.length-1) {
        frame = 0;
        exhibition = frames[0];
        feedback.clear();feedback.enqueue([commandCue("start")]);
        playing = true;
        board();
        tick = setTimeout(advanceExhibition,750);
        break;
      }
      if (playing) {pauseExhibition(); board();} else {playing=true; advanceExhibition();}
      break;
    case "stepAI":
      pauseExhibition(); advanceExhibition(); break;
    case "viewOpponent":
      viewedOpponent = n("seat"); board(); break;
    case "captain":
      chosenDeck = null;
      leader = id;
      lobby();
      break;
    case "resume":
      navigate("match");
      break;
    case "setup":
      navigate("table");
      break;
    case "new":
      if (state.game && state.game.phase !== "finished") {
        show(
          "<h2>Replace saved match?</h2><p>A new match will take its place.</p>" +
            button("Start new match", "confirmnew", "", "primary"),
        );
        break;
      }
    case "confirmnew":
      await mutate("new", {
        seats,
        opponents: opponents.slice(0,seats-1),
        leader,
        deckId: chosenDeck?.id,
        deckRevision: chosenDeck?.revision,
      });
      break;
    case "unit":
      showUnit(n("seat"), uid);
      break;
    case "hand":
      hand(index);
      break;
    case "targets":
      targets(uid);
      break;
    case "replace":
      show(
        '<h2>Replace a character</h2><div class="choices">' +
          state.game.players[0].field
            .map((u) =>
              button(
                card(u.card).name,
                "play",
                `data-index="${index}" data-replace="${u.uid}"`,
                "outline",
              ),
            )
            .join("") +
          "</div>",
      );
      break;
    case "attack":
      await mutate(act, { from: n("from"), to: n("to"), seat: n("seat") });
      break;
    case "play":
      await mutate(act, { index, replace: n("replace") });
      break;
    case "counter":
      await mutate(act, { index });
      break;
    case "zero":
      await mutate("leader", { uid: null });
      break;
    case "block":
    case "attach":
    case "leader":
      await mutate(act, { uid });
      break;
    case "askforfeit":
      show("<h2>Forfeit this match?</h2><p>This ends the practice match for every seat.</p>"+button("Forfeit match","forfeit","","primary")+button("Keep playing","cancelForfeit","","outline"));
      break;
    case "cancelForfeit":
      dialog.close(); break;
    case "forfeit":
    case "end":
    case "pass":
    case "resolve":
    case "keep":
    case "redraw":
      await mutate(act);
      break;
    case "trash":
      show("<h2>Trash</h2>"+displayedGame().players[n("seat")].trash.map(id=>`<p>${esc(card(id).name)}</p>`).join("")); break;
    case "log":
      show(
        '<h2>Match log</h2><ol class="log">' +
          displayedGame().log
            .slice()
            .reverse()
            .map((s) => "<li>" + esc(s) + "</li>")
            .join("") +
          "</ol>",
      );
      break;
    case "inspect":
      detail(resultsById[id]);
      break;
    case "prev":
    case "next":
      offset += act === "next" ? 24 : -24;
      await results();
      break;
    case "register":
      account(true);
      break;
    case "signin":
      account();
      break;
    case "logout":
      try {
        state = await request("logout", {});
        chosenDeck = null;
        dialog.close();
        navigate("table");
      } catch (err) {
        notice(err.message);
      }
      break;
  }
});
document.addEventListener(
  "error",
  (e) => {
    if (e.target.tagName === "IMG") e.target.classList.add("missing");
  },
  true,
);
$("#account").onclick = () => account();
$(".close").onclick = () => dialog.close();
window.addEventListener("hashchange", () => {
  dialog.close();
  if (setup && state) route();
});
try {
  [setup, state] = await Promise.all([request("setup"), request("state")]);
  route();
} catch (e) {
  screen.textContent = "Could not open the table. " + e.message;
}
