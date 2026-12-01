import {saveEvent,readRecording,syncRecordings} from "./browser-recordings.mjs";
void syncRecordings();
window.addEventListener("online",syncRecordings);
let recording, sequence;
function journal(event){
  const saved=saveEvent(recording,sequence++,event);
  saved.catch(e=>{stop();el("status").textContent="Could not save recording: "+e.message;});
  return saved;
}
const matchSeed = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
import { initialize, game, tuned } from "./preload-engine.mjs";
const el = (id) => document.getElementById(id);
let match,
  timer,
  control,
  busy = false;
const stop = () => {
  clearInterval(timer);
  timer = null;
  el("auto").textContent = "Watch AI play";
};
function render() {
  const o = match.observe();
  el("status").textContent = o.winner
    ? "Winner · " + o.winner
    : "Turn " + o.turn + " · " + (o.turnPlayer === o.activePlayer ? o.self : o.opponent).leader.name + " (" + o.turnPlayer + ") · " + o.phase + (o.activePlayer === o.turnPlayer ? "" : " · " + o.activePlayer + " responding");
  el("field").replaceChildren(
    ...[o.self, o.opponent].map((p) => {
      const row = document.createElement("section");
      const heading = document.createElement("h2");
      row.classList.toggle("turn-owner", !o.winner && (p === o.self) === (o.activePlayer === o.turnPlayer));
      heading.textContent = p.leader.name;
      row.append(heading);
      for (const card of [p.leader, ...(p.board || [])]) {
        const img = new Image(62, 87);
        img.alt = card.name;
        img.src =
          "/thumbnails/" + encodeURIComponent(card.cardNumber) + ".webp";
        row.append(img);
      }
      const stats = document.createElement("p");
      stats.textContent =
        p.lifeCount +
        " Life � " +
        p.deckCount +
        " Deck � " +
        p.activeDon +
        " active DON!! � " +
        p.restedDon +
        " rested DON!!";
      row.append(stats);
      return row;
    }),
  );
  const actions = o.legalActions.map((a) => {
    const b = document.createElement("button");
    b.textContent = a.summary;
    b.onclick = () => control.act(o.revision, a.actionId,"human-browser");
    return b;
  });
  el("moves").replaceChildren(...actions);
  el("log").textContent = match.trace
    .slice(-80).reverse()
    .map((x) => x.revision + " " + x.player + " " + x.action)
    .join("\n") || "Match dealt.";
  if (o.winner) stop();
  el("auto").disabled = !!o.winner;
}
async function step() {
  if (!match || busy || match.observe().winner) return;
  busy = true;
  try {
    const seat=match.observe().activePlayer;
    await match.bot();
    await journal({controller:"local-ai",seat,entry:match.trace.at(-1),winner:match.observe().winner});
    render();
    return match.observe();
  } catch (e) {
    stop();
    el("status").textContent = e.message;
    throw e;
  } finally {
    busy = false;
  }
}
const data = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw Error("Could not load " + url);
  return r.json();
};
try {
  const [cards, presets, results, catalogGaps] = await Promise.all([
    data("/api/manual-catalog"),
    data("/preloaded-decks.json"),
    data("/tuning.json"),
    data("/api/catalog-match/coverage"),
  ]);
  const { decks, audit } = initialize(cards, presets);
  el("format-records").ontoggle = async () => {
    if (!el("format-records").open || el("format-rows").children.length) return;
    try {
      const [{duels,teams,builds}, comparison] = await Promise.all([data("/format-results.json"), data("/deck-comparison.json")]);
      el("format-totals").textContent = duels.games + " duels · " + teams.rounds + " team rounds · " +
        teams.partnerships + " legal partnerships. Records use seeded AI games.";
      const record = (w,l) => (100*w/(w+l)).toFixed(1) + "% (" + w + "–" + l + ")";
      el("format-rows").replaceChildren(...(builds || presets).map(p => {
        const row = document.createElement("tr"), solo = duels.records[p.key || p.leader], team = teams.records[p.key || p.leader];
        const bench = comparison.find(b => b.leader === p.leader && b.name === p.name);
        for (const v of [p.name + " · " + p.leader, bench.before + "%", bench.after + "%", record(solo.wins,solo.losses), record(team.wins,team.losses), record(team.teamWins,team.teamLosses)]) {
          const td = document.createElement("td"); td.textContent = v; row.append(td);
        }
        return row;
      }));
    } catch(e) { el("format-totals").textContent = e.message; }
  };
  if (location.hash === "#format-records") el("format-records").open = true;
  for (const id of ["one", "two"])
    for (const p of presets)
      el(id).add(new Option(p.name + " · " + p.leader, p.leader));
  el("two").selectedIndex = 1;
  function showResults() {
    const row = results[el("one").value];
    el("tuned").checked = false;
    el("tuned").disabled = !row?.promising;
    el("results").textContent = row
      ? "Confirmation wins out of " +
        row.games +
        " · Original " +
        row.baselineWins +
        " · Variant " +
        row.variantWins +
        " (−1 " +
        row.cut +
        ", +1 " +
        row.add +
        ")"
      : "";
  }
  el("one").onchange = showResults;
  showResults();
  const api = {
    start(p1, p2, seed = matchSeed(), useVariant = false) {
      if(busy)throw Error("Wait for the current decision to finish.");
      stop();
      const firstDeck=useVariant?tuned(decks[p1],results[p1]):decks[p1];
      match = game(
        firstDeck,
        decks[p2],
        seed,
        "p1",
        false,
        ["p1", "p2"],
      );
      recording=matchSeed();sequence=0;
      journal({controller:"host",type:"start",p1,p2,seed,useVariant,lists:[firstDeck.cards,decks[p2].cards]});
      render();
      return match.observe();
    },
    observe: () => match?.observe(),
    step,
    audit(){const details=audit();return {...details,preloadEngineMissing:details.missingCatalog,missingCatalog:catalogGaps.map(row=>row.id)};},
    recording:()=>readRecording(recording),
    act(revision, id, controller="browser-api", reason) {
      if(busy)throw Error("Wait for the current decision to finish.");
      stop();
      try {
        if(controller==="gpt-6.2-astra" && !reason?.trim())throw Error("Supply the tactical reason.");
        const seat=match.observe().activePlayer;
        match.act(revision,id);
        journal({controller,seat,reason,entry:match.trace.at(-1),winner:match.observe().winner});
        render();
        return match.observe();
      } catch (e) {
        el("status").textContent = e.message;
        throw e;
      }
    },
    trace: () => structuredClone(match?.trace || []),
  };
  window.opSim = api;
  control = api;
  el("start").disabled = false;
  el("status").textContent = "";
  el("start").onclick = () =>
    api.start(
      el("one").value,
      el("two").value,
      matchSeed(),
      el("tuned").checked,
    );
  el("auto").onclick = () => {
    if (timer) return stop();
    timer = setInterval(() => step().catch(() => {}), 450);
    el("auto").textContent = "Pause";
  };
} catch (e) {
  el("status").textContent = e.message;
}
