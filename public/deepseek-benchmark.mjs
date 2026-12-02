const el = id => document.getElementById(id);
const karoo = new URLSearchParams(location.search).get("cohort") === "karoo";
const karooPath = "/benchmark-tables/karoo-mirror-20261201/";
const statusPath = karoo ? karooPath + "status.json" : "/deepseek-live.json";
const trainingPath = karoo ? karooPath + "training.json" : "/deepseek-training.json";
if (karoo) {
  document.title = document.querySelector("h1").textContent = "Karoo mirror matches";
  document.querySelector("h1 + p").textContent = "100 games · OP18-001 · four matchups";
  document.querySelector("th:nth-child(2)").textContent = "Matchup";
}
function gameRow(game) {
  const row = document.createElement("tr");
  for (const value of [game.match, game.mode ?? game.deck, game.first ?? "—", game.revision ? game.turn : "—",
    game.winner ? game.winner + " won" : game.revision ? game.revision + " moves" : "Queued"]) {
    const cell = row.insertCell(); cell.textContent = value;
  }
  const controls = row.insertCell();
  if (game.revision || game.winner) {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = game.winner ? "Replay" : "Watch";
    button.dataset.replay = String(Boolean(game.winner));
    button.dataset.watchGame = String(game.match); button.dataset.watchSeries = karoo ? "karoo" : "original";
    controls.append(button);
  }
  return row;
}
const groupLabels = {engine:"OPAI vs engine",deepseek:"OPAI vs DeepSeek",self:"Model A vs Model B",astra:"OPAI vs Astra"};
async function refresh() {
  try {
    const response = await fetch(statusPath,{cache:"no-store"});
    if (!response.ok) throw Error("Scoreboard unavailable");
    const status = await response.json();
    const done = status.games.filter(g => g.winner);
    el("score").textContent = status.state + " · " + done.length + "/" + status.gameCount + " complete";
    if (karoo) {
      el("groups").replaceChildren(...status.groups.map(g => {
        const p = document.createElement("p");
        p.textContent = groupLabels[g.arm] + " · " + g.wins + "–" + (g.complete-g.wins) + " · " + g.complete + "/" + g.total + " verified";
        return p;
      }));
    } else {
      const wins = done.filter(g=>g.winner==="OPAI").length;
      el("score").textContent += " · OPAI " + wins + " — DeepSeek " + (done.length-wins);
    }
    el("progress").max = status.gameCount; el("progress").value = done.length;
    el("stats").textContent = status.checkpoint + " · " + status.providerDecisionsReturned + " DeepSeek responses · $" +
      status.billedUSD.toFixed(4) + " reported by OpenRouter · " + new Date(status.updated).toLocaleTimeString();
    el("games").replaceChildren(...status.games.map(gameRow));
    const training = await fetch(trainingPath,{cache:"no-store"}).catch(()=>null);
    if (training?.ok) {
      const t = await training.json();
      el("teacher").textContent = "Training · " + t.phase + (t.verifiedGames===undefined?"":" · "+t.verifiedGames+"/"+t.total+" verified");
    }
  } catch { el("stats").textContent = "Reconnecting to the benchmark feed…"; }
  setTimeout(refresh, 5000);
}
await refresh();
