# Local neural training

For catalog-wide self-play, the phone monitor and automatic recovery settings, see [All-deck training](catalog-neural-training.md).

Each hybrid training round refreshes completed simulator recordings before fitting the model. [Sources, data splits, privacy and policy transfer](simulator-training-data.md)

## CPU and CUDA training with archived Astra coaching

On the training PC, run these PowerShell commands from the repository root.

```powershell
.\scripts\neural-hybrid.ps1 -Target 90 -Games 160 -Pairs 64
.\scripts\neural-hybrid.ps1 -History
```

The default feedback controller targets **90% each for system CPU use, system RAM occupancy and GPU compute activity**. Override them independently when starting or while a job is running.

```powershell
.\scripts\neural-hybrid.ps1 -CpuTarget 85 -RamTarget 75 -GpuTarget 90
.\scripts\neural-hybrid.ps1 -StatusRun latest
.\scripts\neural-hybrid.ps1 -UpdateRun latest -RamTarget 65
.\scripts\neural-hybrid.ps1 -UpdateRun latest -Target 90
```

Run the update command in a second terminal. Use a run ID in place of `latest` to select a particular job. Omitted settings retain their current values. The controller samples roughly once per second, also picking up valid changes to the run's `targets.json`. Percentages are system-wide and include other applications.

- **CPU** adjusts the number of active simulator workers during collection and evaluation. Workers park between legal actions as pressure rises and resume from the same state. The full requested set of deals is completed.
- **RAM** governs new workers and the number of resident matches per worker. PPO moves feature tensors into a mapped temporary file when the capture exceeds memory headroom. RAM is a capacity budget: small datasets use only the storage they need.
- **GPU** routes useful policy scoring to CUDA during collection and evaluation. The scorer batches decisions from several live games. When the GPU is busy, adaptive workers score a share on the CPU. CUDA learners and scoring requests also pace their next unit of work under GPU pressure. Game rules, file writes, and audits still use CPU. A small network can finish its matrix work while the next game state is being prepared.
- **Measurements** in `hardware.jsonl` include requested targets, active worker and batch limits, system use, training-process memory and CPU, GPU power, active stages and VRAM. `result.json` summarizes observed usage, controller adjustments and simultaneous target attainment. GPU board watt-hours are a device-only measurement. A utility bill requires whole-system energy and a local rate.

Use `-CollectDevice cpu -EvalDevice cpu` to keep game scoring on CPU while CUDA fits the models. Use `-EvalDevice cuda` to force CUDA evaluation. The default `adaptive` choice routes work using live headroom. These options do not change the number of games, epochs, validation splits or optimizer batch sizes.

In the [RTX 3090 benchmark](../data/neural/localopaimodelv0/gpu-evaluation-benchmark.json), eight workers played 96 seat-swapped deals. Median wall time including startup was 15.35 seconds using CPU scoring and 18.54 seconds using CUDA scoring. Both paths produced identical complete action traces.

In a complete workstation run with 320 training games and 512 evaluation games, adaptive scheduling sent 24,141 training decisions to CUDA and adjusted controls 82 times. Mean system CPU, RAM and GPU use were 53.9%, 63.2% and 7.1%. The GPU peaked at 53%. The run took 163.4 seconds and used 2.27 Wh at the GPU board. An earlier CPU-scoring run of the same size took 131 seconds and measured 1.07 GPU-board Wh. Deal seeds and pipeline revisions differed. For this small network, the adaptive run increased measured GPU activity and took longer. [Run history](../data/neural/localopaimodelv0/hybrid-history.json)

### How matches enter the training data

Split by deal before shuffling decisions. Keep both players' actions, branches from the same position and the terminal result on the same side of the training/validation split. This prevents a nearly identical board from appearing in both sets. While computing the value of an earlier move, PPO follows each player's decisions in turn order through the end of the match. Once those targets are computed, a gradient update can combine moves from many training games. In evaluation, compare a seat-swapped pair as one deal. The match history and per-move records are both useful.

Each run collects the requested number of Roger mirror games in each of two lanes, self-play and play against the frozen engine. The CPU runs the rules and legal moves. CUDA fits both PPO candidates and trains on saved Astra decisions while CPU work continues. CUDA batches independent training folds within available GPU memory. Training targets guide admission and do not guarantee exact utilization between samples. On Windows, use `-Python` to override the CUDA interpreter. It needs PyTorch, NumPy and psutil, with Node and nvidia-smi on PATH.

The GPU learns the expert's chosen legal action from completed Roger replays. Up to ten folds hold out whole games, and games carry equal weight. A separate network fits all examples using the epoch selected by the folds. Compare four checkpoints on fresh identical seeds with independent shuffles and swapped player seats. They are the incumbent, local PPO, a half-sized PPO update, and that same half-sized update combined with half of the expert update. Compare the latter two to estimate the contribution of coaching. The game benchmark runs against the frozen engine. Cross-validation agreement measures imitation. Playing strength is measured separately.

Every run gets a UTC ID under `runtime/training/hybrid` with its checkpoints, dataset hashes, traces, benchmark games, paired improvement statistics and sampled hardware usage. Failures keep their logs. Repeated rounds start independent experiments from the deployed model. The runner makes zero Astra requests and leaves promotion to a separate confirmation on fresh seeds.

### Getting more from an Astra review

1. Start with previously paid decisions. The runner reconstructs the legal menus of the archived matches and trains from those choices.
2. For new positions, inspect `coach-queue.json`. At most five distinct phase and action-type combinations are selected per run. OPAI preferred an action whose initial continuation lost while the alternative won. Smaller score margins rank first. The runner then plays eight additional pairs of continuations on the same deal with seeded variation. It drops decisions where fewer than two pairs change outcome and files strongly one-sided comparisons under `resolvedLocally`. The shortlist contains the remaining decisions where an expert review could resolve a tactical trade-off. These repeated continuations share the original hidden deal.
3. If commissioning a review, send only the public `question` and its key. Batch several positions and share card text once. Ask for two legal indices and a short tactical reason. Keep rollout outcomes and OPAI's ranking private while the teacher answers.
4. Save replies with the format below and import them once. The importer checks legal indices and rejects conflicting answers. The next hybrid run includes cached choices in the expert dataset. Queue generation skips those exact questions. The best action supplies the training label. The runner-up and explanation remain available for diagnostics.

```json
{"teacher":"gpt-6.2-astra","effort":"low","reviews":[{"key":"<question key>","best":0,"runnerUp":1,"reason":"<one tactical reason>"}]}
```

```powershell
node scripts/neural-coach-cache.mjs runtime/training/hybrid/RUN_ID/coach-queue.json answers.json
```

Use a small, fixed review budget. Track better and worse seat-swapped deals per reviewed position, and record actual cost or quota separately when available. Reserve full Astra games for independent evaluation after a candidate improves locally.

`localopaimodelv0` is the experimental neural player for the preloaded Roger mirror. `localopaienginev0` is the programmed player. Its existing dated policy versions still identify the specific strategy used in a match.

From the repository root on the training PC, run:

```powershell
.\scripts\neural-run.ps1 -Games 2048 -Workers 4 -Epochs 12 -Pairs 20
```

Four CPU workers play independently seeded games using standard player visibility. The GPU trains one network at a time, with a new run directory for every invocation. Each epoch is one pass over the training decisions. The console reports collection progress, validation after each epoch, and a seat-swapped match result at the end. Local training and play require no model API. On another machine, use `-Python` to select an interpreter with PyTorch and NumPy, and `-Device cpu` for a CPU-only run.

**Training data.** Both seats use the programmed player, with occasional random legal choices to explore different positions. Exploration affects the outcome but those random choices are excluded as teaching examples. The network scores the actions the rules engine offers. It sees the acting player's hand, the public battlefield and prompt, plus public opponent counts. Draw order, Life contents and the opponent's hand are excluded. Collection stops on an unfinished game or a mismatch between the recorded action and the legal menu.

**Two training objectives.** The default `-Objective imitation` learns choices from winning seats. `-Objective outcome` uses both seats to estimate the eventual win probability for actions actually taken. Neither supplies outcomes for unplayed alternatives. Current training is offline, using engine-generated games. Testing a learned player against a frozen opponent measures how these scores behave under its own play.

**Reading results.** The trainer separates games before fitting normalization or weights. Its best validation checkpoint becomes `model.json` for Node inference and `best.pt` for PyTorch. Validation agreement measures copying. Outcome AUC measures how often winning examples score above losing examples. Gameplay strength is measured separately on fresh, paired shuffles with identical lists and matched deck order. The model goes first once and second once per pair. An unfinished game is counted separately.

Each run keeps data, dataset metadata, epoch metrics, weights and paired match results in its own directory under `.cache/neural`. Use a fresh seed namespace for a final assessment after comparing candidates on development seeds:

```powershell
node scripts/neural-evaluate.mjs .cache/neural/YOUR_RUN 20 fresh-seeds-01
```

The training runner does not automatically replace the programmed opponent in live matches.

## Published v0 experiment

The first training dataset contained 128 games. The larger dataset contained 2,048 games, of which 410 were held out for validation. Both used action menu revision 3. Gameplay evaluation of the larger models used revision 4, which also enumerates Shanks' bottom-deck ordering choices. The v0 encoder does not distinguish every order.

The larger imitation model won two of 32 development games and the outcome model won one. The selected imitation checkpoint then won two of 64 final games across 32 additional paired shuffles, one win from each seat. The shipped programmed engine remains stronger in this matchup. The exact deal results, engine version, weight hash and per-epoch validation measurements are under `data/neural/localopaimodelv0/`.

To play the trained checkpoint in the browser, open the catalog table, choose **Set up Roger mirror vs neural AI**, then start the match. The neural controller is available for the premade Roger 1v1 mirror.

## Timed policy improvement

From the repository root, run `scripts/neural-hour.py` with the CUDA-enabled Python interpreter. For example:

```powershell
& D:\Programs\Miniconda3\envs\comfyui\python.exe scripts/neural-hour.py --minutes 60 --games 144 --workers 4 --epochs 10
```

Each generation uses the previous learned player's own games against a pinned programmed engine. At a student decision, an independent copy of the position lets the engine recommend a legal move without changing the game being collected. The student still executes its own move. Training keeps proposals from both winning and losing games. For selected disagreements, complete simulations compare alternative actions across matched samples of hidden cards. The data distinguishes the teacher move, the move actually played, and the final training label. These offline continuations are estimates under a particular rollout opponent.

The v2 neural policy sees only the acting player's visible information. It scores the legal menu with a PyTorch network. Validation groups are complete deals, kept separate by a stable hash when newer games are added. The dense action scorer is exported to JSON for deterministic Node inference. Old v1 checkpoints retain their original feature encoder.

The run directory contains `status.json`, one folder per generation, per-epoch losses, captured datasets and paired game results. New correction datasets include full action ledgers with seat, revision and indexed legal choice. The replay verifier reconstructs the game, checks each decision's visible features and validates the winner. Run it independently with `node scripts/neural-verify-ledger.mjs PATH_TO_CORRECTIONS_JSONL`.

Repeated development matches guide checkpoint selection. A candidate that exceeds 50% on development gets fresh seat-swapped confirmation games. Early stopping uses a one-sided exact test on paired sweeps and losses, with a spending schedule to account for repeated attempts. One win, an isolated winning shuffle, or a high rate of copying the teacher does not trigger promotion. The script reserves time for a separate end-of-budget evaluation. Experimental checkpoints stay in their run directory until selected for release.

### Reinforcement learning and opponent pools

The policy can also learn directly from game outcomes with clipped PPO updates. The collector samples from the model's probability distribution over the legal menu and records the action actually taken, its probability, actor, seed and eventual result. The trainer checks that it can reproduce those probabilities from the originating checkpoint, excludes held-out deals, and limits the size of the policy update. Evaluation uses the same deterministic action selection as the live game.

To mix opponents, append frozen model file paths after the temperature in the rollout command. Half the games use the programmed engine; the remaining games rotate through the supplied checkpoints, with both student seats represented for each opponent. Supplying the starting checkpoint adds self-play. Supplying an earlier checkpoint adds historical opponents. With no checkpoint paths, all games use the engine. The manifest records opponent hashes.

```powershell
node scripts/neural-rl-collect.mjs START/model.json RUN/games.jsonl training-seed 192 2 0.8 START/model.json OLDER/model.json
& D:\Programs\Miniconda3\envs\comfyui\python.exe scripts/neural-ppo.py START/model.json RUN/games.jsonl RUN --device cuda
node scripts/neural-evaluate.mjs RUN 16 development-seeds
```

The diagnostic command `node scripts/neural-diagnostics.mjs PATH_TO_CORRECTIONS_JSONL` breaks disagreements down by stage, phase and action. A pass against a hitting attack at zero Life is particularly informative when a verified defensive line survives. Training can give verified rescues extra weight while reporting ordinary unweighted validation scores.

### Retaining a run

To keep completed captures outside the cache, run `python scripts/neural-archive.py SOURCE_DIR runtime/training/RUN_ID`. Each ZIP includes its dataset, manifest and full action ledger when one exists. The archiver verifies the available hashes and reads back each new ZIP before indexing it. The archive stays local. `scripts/neural-compare.py` compares two evaluations against the same engine on the same deals, grouping the two seats together.
The timed runner now bootstraps from local engine demonstrations and runs a mixed self-play PPO generation every third round. Set `--league-every 0` for correction-only training. All stages run locally, including rule checks, replay validation, checkpoint selection, and the final benchmark.

### Earlier Roger checkpoint (77fd3d16579d)

The hour-run release uses the v2 encoder and a learned terminal-defense adjustment. At inference the local server scores the legal menu with the exported neural weights. The fixed programmed engine remains available separately.

Across the same 48 fresh seat-swapped deals, the original neural model won 10 of 96 and the replacement won 51 of 96. A separate replication of the replacement finished 101–91. The improvement over the original model was statistically clear. Neither individual benchmark establishes superiority over the programmed engine at the 5% significance level. The original checkpoint, full scorecards, per-deal comparison and training provenance are under `data/neural/localopaimodelv0/`. The release checkpoint SHA starts with `77fd3d16579d`.

### Separate one-hour self-play and engine tracks

Run the two commands below from the repository root in separate terminals. Give each run a new output directory and training seed. Using the same benchmark tag makes the two controllers play exactly the same evaluation deals.

```powershell
& D:\Programs\Miniconda3\envs\comfyui\python.exe scripts/neural-track.py runtime/training/self-run --opponent self --parallel-tracks 2 --seed train-self-01 --benchmark compare-01
& D:\Programs\Miniconda3\envs\comfyui\python.exe scripts/neural-track.py runtime/training/engine-run --opponent engine --parallel-tracks 2 --seed train-engine-01 --benchmark compare-01
```

Both seats use the preloaded Roger list with independently shuffled decks. In self-play, both seats sample legal actions from the same frozen neural weights. Both seats contribute training examples, each with its own win or loss. The entire deal stays in one training or validation split. Earlier captures with one exploring seat remain readable. In engine play, the exploring neural seat faces the fixed programmed policy with standard visibility. A track retains the complete trajectories, model hashes, behavior probabilities, outcomes, optimizer metrics and portable checkpoints in its own directory.

The trainer fits a public-position value estimator on separate deals to assign credit to decisions throughout the game. Recent decisive branch comparisons from the same track provide additional preference examples. On selected turns, it also branches two legal moves from the same deal and compares their terminal results against the same type of opponent. These branch comparisons are training labels. Live inference uses only the learned network. A bounded PPO update is benchmarked as a challenger; failed updates do not displace the best checkpoint. Development uses 24 paired deals. The final 128 paired deals are evaluated after freezing the selection. The final benchmark can run beyond the training time limit.

`node scripts/neural-verify-rollout.mjs DATA_JSONL SOURCE_MODEL_JSON 12` independently reconstructs 12 evenly spaced recorded games from a pure track. It checks the exact visible input vectors, acting seat, commands, frozen opponent choices and winner. Omit the sample count to verify the whole capture.
To test a joint checkpoint without mixing either training dataset, use `scripts/neural-blend-tracks.py SELF_DIR ENGINE_DIR OUTPUT/model.json` after both selections freeze. It takes the arithmetic mean of corresponding weights and requires identical public input normalization and a common starting checkpoint. Evaluate it with the same independent layout and held-out seeds. The separate track weights and captures remain available for future training.

## Local hardware calibration

Run `python scripts/neural-calibrate.py` while the workstation is free. This measures complete self-play collection at several worker counts, including startup and disk writes. The calibrator checks every training row by deal and saves the smallest worker count within 5% of the measured peak. The timed runner uses the host-specific profile automatically. Use `--parallel-tracks 2` to split that budget between two runs, or `--workers N` to override it. Keep a fixed games-per-round setting to bound RAM while increasing the duration for larger runs. The wall-clock cap covers collection and optimization; benchmark time is additional.

The [training scorecard](neural-training-metrics.md) defines 30 measurements for replay prioritization, model comparison and learning diagnostics.


### Independent-shuffle release (2706a65983cd)

Two local training tracks ran against separate opponents. Self-play fitted on 7,680 games, and engine play fitted on 7,360. The engine-trained candidate achieved 156 wins in 256 held-out games. On a separate, predeclared replication of 192 seat-swapped deals it won 230/384 games (59.9%); the previous neural model won 200/384 on those same deals. The engine-trained candidate improved on 44 deals, regressed on 20, and tied on 128 (one-sided paired sign test p=0.00185). This is evidence for the independently shuffled preset Roger mirror at standard visibility and engine search difficulty zero. The released player remains a neural action scorer and does not consult the engine to choose live moves.

The self-play and blended weights, raw results, sampled scorecards, timing measurements and released engine-trained checkpoint are in [the experiment directory](../data/neural/localopaimodelv0/20261130-independent/). Full local captures and training states remain under `runtime/training/selfplay-20261130` and `runtime/training/engineplay-20261130`.
