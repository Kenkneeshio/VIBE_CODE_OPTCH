const steps = [
  [
    "Decks & deal",
    "SETUP",
    "Two deck lists and a seed",
    "Card IDs, approved deck lists and a seeded match setup. The simulator reads costs, stats and effects from card records. Artwork identifies the printing on screen.",
    "A reproducible initial game state and a controller assigned to each seat.",
    "The browser supports 1v1 and Buddy Battle. The catalog training and Karoo experiments shown here run 1v1. A seat-swapped test reuses the deal and switches who controls each seat.",
    "Deck lists",
    "Initial state",
    "catalog-game.mjs",
  ],
  [
    "Legal choices",
    "CPU · SIMULATOR",
    "The rules engine offers a move",
    "Game revision, decision-maker, turn phase, battle step and any pending effect prompt.",
    "An ordered legal menu for the current decision-maker.",
    "A counter or blocker can give the defending seat a decision during the other player’s turn. The simulator resolves the submitted command, updates the board and checks for the next prompt or winner.",
    "Match state",
    "Legal menu",
    "catalog-game.mjs",
  ],
  [
    "Score moves",
    "POLICY · INFERENCE",
    "Rank the legal menu",
    "The acting seat’s observation, public combat data and one feature vector per choice.",
    "An action index and, during sampled self-play, its behavior log-probability.",
    "The catalog neural encoder describes resources, cards and actions. The policy scores each available choice. Self-play can sample using temperature. Batched scoring can send many independent positions to CUDA while the CPU continues running rules.",
    "Observations",
    "Action scores",
    "scripts/neural-rl-collect.mjs",
  ],
  [
    "Record games",
    "ROLLOUT · STORAGE",
    "Keep the decisions together",
    "Seed, controller seats, legal menus, chosen actions, behavior probabilities and final outcome.",
    "Replayable action sequences and training examples linked to a deal and checkpoint.",
    "Forced moves advance the match. Choices with multiple legal options supply policy examples. Tournament collection can group several matches together, and the manifest identifies the deck schedule and behavior checkpoint.",
    "Game actions",
    "Rollout files",
    "scripts/neural-rl-collect.mjs",
  ],
  [
    "Replay audit",
    "VERIFICATION",
    "Check the data before fitting",
    "A collected rollout, its metadata and the checkpoint that generated it.",
    "An audited batch or a stopped training stage.",
    "The catalog runner asks the verifier to replay a sample before PPO fitting. Replaying a sequence can catch changed menus, action mismatches and result drift. A passing sample is narrower than a proof that every card interaction is correct.",
    "Rollout sample",
    "Verified sample",
    "scripts/neural-verify-rollout.mjs",
  ],
  [
    "Fit weights",
    "GPU · OPTIMIZER",
    "Update the policy on CUDA",
    "Training deals, recorded actions, prior action probabilities and outcome-based advantages.",
    "A checkpoint selected from the tested epochs, possibly the starting weights.",
    "PPO clips changes in policy probability and uses a KL penalty against the frozen starting policy. Validation uses separate deals. A candidate epoch must improve validation loss within the KL limit. In whole-tournament mode an optimizer step groups an entire training tournament.",
    "Training batch",
    "Candidate weights",
    "scripts/neural-ppo.py",
  ],
  [
    "Evaluate",
    "PAIRED MATCHES",
    "Measure whether play improved",
    "A candidate, a fixed opponent and a seeded paired evaluation schedule.",
    "Development results and a final holdout comparison.",
    "The catalog run normally checks development every fourth round when time allows. It selects a candidate and compares candidate and reference against the engine on the same holdout schedule. Development and holdout serve different purposes.",
    "Checkpoints",
    "Paired results",
    "scripts/neural-catalog-hour.py",
  ],
  [
    "Keep or retry",
    "SELECTION",
    "Choose the next starting point",
    "Validation results, development history and any Karoo-specific post-training exam.",
    "A retained training seed, another recovery trial or a finished run.",
    "Plateau recovery can broaden exploration, reduce the learning rate or retry the best checkpoint. A Karoo-only follow-up tests a challenger on mirrors and other leaders before retaining it as a future training seed. A trial checkpoint and the game’s released model can differ.",
    "Evaluation",
    "Next checkpoint",
    "scripts/neural_posttraining.py",
  ],
];
const $ = (id) => document.getElementById(id);
const nav = $("stations");
const operations = [
  "Deal",
  "Rules",
  "Policy",
  "Record",
  "Replay",
  "PPO",
  "Compare",
  "Select",
];
let current = 0,
  timer;
const motion = matchMedia("(prefers-reduced-motion: reduce)");
function show(i) {
  current = (i + steps.length) % steps.length;
  const [label, kind, title, input, output, body, left, right, source] =
    steps[current];
  for (const [id, value] of Object.entries({
    stageTag: kind,
    title,
    input,
    output,
    text: body,
    vizL: left,
    vizR: right,
  }))
    $(id).textContent = value;
  $("operation").textContent = operations[current];
  $("code").href =
    "https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/blob/1cce43524162b0c633c7a8a68f89d797267cdbfa/" +
    source;
  Array.from(nav.children).forEach((b, n) =>
    b.setAttribute("aria-current", String(current === n)),
  );
}
function playback(play) {
  clearInterval(timer);
  timer = undefined;
  if (play) timer = setInterval(() => show(current + 1), 9000);
  document.body.classList.toggle("playing", play);
  $("play").textContent = play ? "Pause tour" : "Play tour";
  $("play").setAttribute("aria-pressed", String(play));
}
steps.forEach(([name], i) => {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => {
    playback(false);
    show(i);
  };
  nav.append(b);
});
$("prev").onclick = () => {
  playback(false);
  show(current - 1);
};
$("next").onclick = () => {
  playback(false);
  show(current + 1);
};
$("play").onclick = () => playback(!timer);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) playback(false);
});
motion.addEventListener("change", () => {
  if (motion.matches) playback(false);
});
show(0);
playback(!motion.matches);
async function refresh() {
  try {
    const r = await fetch("./ledger.json", { cache: "no-store" });
    if (!r.ok) throw Error();
    const d = await r.json();
    if (!Number.isFinite(d.games) || !Number.isFinite(d.decisions))
      throw Error();
    $("games").textContent = d.games.toLocaleString();
    $("decisions").textContent = d.decisions.toLocaleString();
    $("phase").textContent =
      d.phase === "finished"
        ? "Last run finished"
        : "Last reported phase · " + d.phase;
    $("asof").textContent =
      "Ledger updated " + new Date(d.updated * 1000).toLocaleString();
  } catch {
    $("phase").textContent = "Run ledger unavailable";
    $("asof").textContent = "You can still explore every stage of the tour.";
  }
}
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 15000);
