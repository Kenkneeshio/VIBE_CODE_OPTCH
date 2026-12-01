# All-deck 1v1 training

Run `.\scripts\train-all-decks.ps1` in PowerShell on the training PC. The default is a one-hour local session. Engine evaluations run after the playing checkpoint freezes. The phone dashboard is at `/training-watch.html`; a lightweight scoreboard is at `/training-status.html`. Select a training round, select a tournament, tap an entrant’s result, and use **Watch this tournament’s deal** to inspect a public-board replay. Controls include pause, previous/next move, a scrubber and playback speed.

## What gets trained

The catalog fork starts from the local catalog champion if one passed independent evaluation, otherwise from the released Roger policy. The first catalog fork preserves the original model’s scores through zero-initialized input weights. A public Leader and action-card encoding expands the input from 200 to 272 values. The network has 120 and 50 hidden units and one legal-action score. Its 38,861 trainable weights and biases stay fixed in number during a session. Updating changes their values.

The trainer parses the preload, archive, tournament, Buddy preset, starter and local SQLite saved-deck lists through the catalog rules. It deduplicates mechanically identical card lists, records rejected entries, and shuffles the eligible pool deterministically. Both seats train from the same frozen policy in each update using independent draw orders and public information. Imported completed simulator games can contribute a separate public value estimate when it improves the cross-validation score.

## Tournament groups and settings

Each model-controlled entrant keeps one deck and meets three distinct opponents. Each pairing plays four games. The two entrants swap starting seats, so each goes first twice. The table awards a win for each completed game and shares ranks on ties. The run records each move, shuffled deal, entrant, opponent, rematch number and final outcome.

One update can contain several independently scored tournaments. With 384 games, 64 entrants each play 12 games. Automatic sizing chooses a compatible field size while keeping at least four complete tournaments per update for validation and cross-fitting. Memory pressure or unstable recent checkpoint updates favor more independent groups. The scheduler reads the local run’s `scoring.json` before each collection. Set `entrants` to a compatible 4, 8, 16 or 32 to override the automatic field size. Set it to `"auto"` to resume automatic selection.

```powershell
.\scripts\train-all-decks.ps1 -Minutes 60 -Games 384 -Minibatch 96 -Epochs 4 -Patience 2
```

**Games** is the number of fresh deals collected for an update. **Minibatch** is the number of decisions used for one optimizer step. **Epochs** caps the passes through that round’s training decisions. The default checks validation after each pass, stops after two passes without sufficient improvement, and keeps the input weights if no epoch clears the loss and policy-change checks. Four successive rejected updates reduce the next optimizer step size. Each tournament stays together for training, validation and critic folds. Repeated training evaluations use a separate group of deals to select a candidate. The final independent evaluation uses seat swaps against the frozen programmed engine at search level zero.

The run writes its settings, validated data, checkpoints, scores and hardware samples in `runtime/training/catalog-selfplay-*`. The exporter creates `summary.json` and `catalog-candidate.json.gz`. A candidate can become the starting point for future local training if it improves on the starting model in a one-sided paired sign test at 0.05 and its deal-bootstrap lower 95% win-rate bound exceeds 50% against the engine. Serving a new browser player is a separate deployment decision.

## Hardware readings

The all-deck runner starts with 95% targets for CPU, RAM, GPU compute and VRAM in its live `targets.json`. CPU rules workers create legal game states. The adaptive CUDA scorer batches decisions across simultaneous games. The learner stages reusable training features and frozen reference scores in VRAM when there is headroom. It falls back to host memory when needed. System RAM and VRAM percentages measure occupied capacity. GPU activity measures time doing work. Stage timing, games per hour, GPU-scored decisions and prediction performance provide checks on whether increasing load helps.

The faster optional JSON decoder can be installed locally with the trainer’s Python interpreter using `python -m pip install --only-binary=:all: --target runtime/training/python-libs orjson`. The standard-library fallback supports the same dataset. The dashboard samples NVIDIA hardware directly and shows the latest reading beside a recent average and peak. It also shows current core and memory clocks, board-memory occupancy, and system RAM used and total.


## When progress stalls

Future runs measure both accepted validation updates and the best recurring engine development score. After four rejected rounds the collector increases action sampling temperature to 0.95 and halves the requested learning rate. At eight it resumes from the best development checkpoint, samples at 1.1, doubles decisions per optimizer step and uses one quarter of the base learning rate. Twelve consecutive rejected updates end training early. Twenty rounds without a higher development score also end the run, even if validation keeps accepting weight changes. The run still evaluates the frozen candidate on fresh held-out deals. Use `-StaleRounds` to change the four-round patience interval. The time budget remains an upper limit.

During stable periods CPU workers can collect the next batch while CUDA fits the current one. The capture is eligible only for the exact selected policy hash, sampling temperature, deck pool, schedule seed and offset. An independent background job evaluates the frozen starting model. The runner verifies the reference provenance before using that score.

## Reading the training room

The phone monitor puts host resources and model progress first. The checkpoint summary shows the parameter count, encoder, layer widths and measured file size for this run and the released model. Disk occupancy covers the training volume. The run subtotal covers files below the displayed run directory. The flow highlights the current phase, and **Preview flow** walks the diagram once, including after training ends.

The three top tens cover committed self-play rounds in this run. A Leader appearance counts one seat in a game. A non-Leader card counts when played from hand or spent as a counter. A combo counts two distinct cards played from hand by the same seat on the same turn. Repetitions within a game count once per seat. Rankings use the lower Wilson estimate and require at least 20 appearances. These observational rates include deck, opponent and game-length effects. The compact tournament and match panels retain tournament selection, move scrubbing and full standings.

Prior captures can be indexed once with `python scripts/neural-backfill-rankings.py <run-directory>`. This replays each archived game, resolves the actual card numbers and verifies the winner. New captures write the same counters during play.

## Six-hour Astra replay curriculum

Run `.\scripts\train-astra-tournaments.ps1` to warm-start the catalog model from the frozen checkpoint that played Astra Medium, then train locally for six hours. The replay lessons include complete, verified Astra matches. Separate games are reserved before imitation, including the Franky Medium mirror. The warm-up fits full-game-weighted teacher choices and selects the epoch by cross-validation inside the training partition. The independent replay exam reports game-weighted exact agreement and log loss. A closing-position drill checks whether a selected attack wins against every legal defense explored and marks unresolved searches explicitly.

The offline rematch uses recorded Astra choices as long as the committed action history matches exactly. After the first different action, a frozen local imitation policy controls the opposing seat. The result records where the game diverged and how many opponent choices came from each source. The live 25% and 50% milestones require independent matches against real Astra 6.2 Medium.

In this preset, four entrants meet three opponents four times each. Every policy update accumulates gradients over all 24 games of a tournament before adjusting weights. The 96-decision GPU microbatch limits memory. Every critic update also uses a whole tournament. Sixteen tournaments form a 384-game collection, with 13 used for learning and three for validation. Each local plateau ends the current attempt and restarts from the best development checkpoint on fresh tournaments within the six-hour budget. The original checkpoint, intermediate weights, final holdout, and replay results are retained in the run directory.

Whole-tournament PPO divides its advantage estimates by their root mean square on the training tournaments. This keeps the game-return signal on a consistent scale as games and decks change. The same scale applies to validation. The metrics record it under `trainingAdvantageRms`. The limit on policy drift and the final paired engine evaluation still apply.

For the 25% and 50% milestones, freeze the candidate before a live Astra Medium series. Preselect the deck pool and sample size, use new shuffled deals, and alternate seats. Report the win fraction and a confidence interval that groups seat-swapped games from the same deal. An observed rate can guide the next experiment. Claim a verified milestone only when the lower confidence bound reaches the target on a fresh series.

For periodic live checks, run `python scripts/neural-astra-quarter.py RUN astra-quarter-SERIES --start OFFSET_TIMESTAMP --slots COUNT` from the project directory with the signed-in desktop Codex executable available. The timer starts one mirror per 15-minute slot within the specified limit. It freezes the best development checkpoint at each start, rotates Roger, Franky and Nami, and alternates the first seat. Verified replays, model weights and schedules are stored under `data/training/`. The training monitor shows each result. Late starts older than 90 seconds are skipped to prevent a burst of catch-up games.
