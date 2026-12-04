# Local duel and Buddy model training

Open `/dual-training.html` on the game server to monitor two separate history-aware policies. Each inherits the existing catalog policy and adds player-visible card statuses, the last 16 public actions in order and counts from earlier actions. Each format keeps its own weights, optimizer, deck pool and champion. Self-play uses the same frozen checkpoint for every seat in a game. Each tournament has four entrants (teams in Buddy), six pairings and four games per pairing. The trainer retains the complete action sequence, deal, decisions, outcome and model provenance.

## Start or resume

On the training PC, run this from the project directory using Python with CUDA PyTorch, NumPy, psutil and filelock installed.

```powershell
& 'D:/Programs/Miniconda3/python.exe' scripts/dual-history-watch.py --run-id my-4h-run --hours 4 --pods 2 --max-pods 4
```

Reusing a run ID resumes the original deadline and deals. A new ID starts a fresh run with the last promoted champion of each format, or the catalog baseline on first use. Use `--storage` and `--baseline` to override the workstation defaults. The live status is in `runtime/training/dual-history/status.json`. The default checkpoint registry is `D:/OP-Sim-Game/training/dual-history/champions`. Each run's tournament replays, both sides of its independent evaluations, resource samples and checkpoints are in the adjacent `runs` directory.

## What advances

Every completed update fits a challenger using both winning and losing decisions. The challenger can carry its optimizer forward while a result is inconclusive. It must pass a paired screen and an independent confirmation on unseen deals before it replaces its format's champion. Both halves of each evaluation reuse the same deal and exchange which model controls which side. The monitor reports scores against that specific incumbent. The optimizer, resource adjustments, replay and checkpoint comparisons run on the local PC.

Installing the optional Python package `isal` accelerates writing complete game replays. Both writers produce standard gzip files with the same decoded game data.

Rules workers send float32 observations directly to the local inference process. The scorer batches requests already waiting on the GPU and can queue both policies in a paired evaluation together. Saved games retain the original portable gzip/JSON format. Set `OPAI_HISTORY_WIRE=legacy` before launching the trainer to use the text transport.

During a model update the trainer decodes legal moves and public history into a bounded GPU cache. It leaves at least 2 GiB free when sizing that cache, caps the allocation at 2 GiB, and falls back to host memory or streamed minibatches under memory pressure. Both paths retain the original minibatch order, targets and optimizer.

Buddy also adjusts the optimizer using four consecutive paired screens against the same incumbent. Repeated losses on both seats of a deal can reduce its learning rate. Split deals alone leave the rate unchanged. Each completed epoch records the rate used and the rate selected for the next batch.

At the end of the timed session, the local supervisor compares each promoted champion with its own starting model on 32 fresh pairs. These games are held out of training and promotion. Identical checkpoints skip the comparison. The report is `final-evaluation.json` in the run directory. To repeat or resume that exact exam, run `python scripts/dual_history_final.py RUN_DIRECTORY` using the CUDA Python installation.

## Buddy attack-target calibration

Buddy OPAI can learn a preference between two opposing Leaders after choosing to attack with a particular card. When exactly one opposing Leader has Life, an undefended hit against the empty Leader does no damage. Both opponents can block or counter. The calibration applies when the attacker can reach the other Leader’s public power. It skips unreviewed card effects, indistinguishable copies of an attacker, and positions where both Leaders have zero Life. When sampling, both targets remain possible and the combined probability of attacking either Leader stays constant. Greedy evaluation preserves the model’s original choice of attacker or other action.

The fitted coefficient is in `data/training/calibrations/buddy-leader-target-v1.json`. The trainer can seed it into a Buddy challenger by loading it with `history_policy.load_buddy_target_calibration` and passing the result as `buddy_target_prior` to `fit_candidate`. The loader verifies the founder, rules, card database, feature schema and deck pool. Subsequent self-play and PPO fitting use the same adjusted probabilities. The fitted coefficient, weights and optimizer moments survive a checkpoint save and reload. Promotion still requires fresh paired games.

To stage that experiment for a matching campaign, copy the calibration to `RUN_DIRECTORY/buddy/challenger-calibration.json` before starting or resuming the trainer. The next newly fitted Buddy challenger inherits it. The current self-play champion serves every seat until a challenger earns promotion.

The calibration used 24 archived matches and was checked against 12 other matches grouped by tournament pairing. It preferred the damageable Leader on 99.3% of 277 eligible held-out comparisons, up from 59.6%. Against the frozen Buddy founder on 22 supported deck lists, it won 39–9, 37–11 and 33–15 on three separate sets of 24 paired deals. The third set was scheduled after the first two passed a predefined score threshold. The production checkpoint reproduced all 48 game transcripts in the first set. These comparisons measure the calibrated policy against this founder. The end-of-run exam uses separate deals and the final promoted weights.

## Scheduled duel strength audit

During a four-hour run, a local audit can test smaller 1v1 improvements that a short promotion screen may miss. At 90 and 180 minutes after the recorded start, it pins the first completed duel epoch at or after that time. Each pin includes the epoch’s actual challenger, the incumbent it trained against, the ordered deck manifest and a runnable copy of the rules and scoring code. Changing the live champion or restarting the watcher keeps the original comparison intact.

Run this from the project directory. It uses one low-priority rules process and batches up to 12 live games for shared GPU inference. It requires the trainer’s Python environment with SciPy. The watcher schedules both looks locally and exits at the run deadline. Reusing the command resumes finished game files and pending looks. Add `--register-only` to timestamp the plan without launching the watcher.

```powershell
& 'D:/Programs/Miniconda3/python.exe' scripts/dual_history_small_gains.py --run 'D:/OP-Sim-Game/training/dual-history/runs/history-20261203-dual-4h'
```

Each look draws 768 fresh random deals from the run's frozen deck pool. Each deal has two independently selected deck lists, a shuffled draw order and one choice of opening priority. Two games then swap the controllers on the same deal. Watch `duel-small-gains-v1/status.json` and each look’s `progress.json` for counts and estimated time. `minute-90/results.json` and `minute-180/results.json` contain the complete statistical results. Each look also retains its schedule, checkpoint hashes, per-game transcripts and a SHA-256 index.

The challenger needs a positive score advantage and a one-sided exact paired sign-test p-value at or below 0.0125 to meet the prespecified threshold. Two scheduled looks cap the overall false-positive probability at 2.5% under their null hypotheses. A pair that splits its two games is uninformative for the sign test. The report gives win/loss/draw counts, paired score and win-rate intervals, and the exact interval for the fraction of informative deals favoring the challenger. An incomplete look reports progress only. A look registered after its scheduled time is marked retrospective. All audit outcomes stay outside self-play, checkpoint promotion and the independent final exam.

A qualifying 180-minute challenger can enter a separate promotion test. Run `python scripts/dual_history_duel_confirmation.py --run RUN_DIRECTORY` with the trainer's Python environment. The test freezes the same checkpoints, registers 768 new paired deals and records both seat assignments. At an epoch boundary the trainer checks the full game transcripts, requires a score above 50% and a paired one-sided p-value at or below 0.0125, then verifies the incumbent still matches before publishing the winner. The dashboard shows the independent test and the trainer's adoption separately.

## Measuring a training change

The December 4 training report is available under **Dual training → System resources** at `/benchmarks/history-20261204.html`. Two counterbalanced runs on the local RTX 3090 cut the median time for 240 games and both model updates from 32.93 to 21.56 seconds. Throughput increased 52.7%. A separate test used 128 new deals per format, playing both seats on every deal.

| Native checkpoint | Optimizer steps in this update | Wins–losses against parent | Score and paired 95% interval |
| --- | ---: | ---: | --- |
| `Opai20261204v1.0-1v1` | 134 | 131–125 | 51.2% (48.0–54.3%) |
| `Opai20261204v1.0-Buddy` | 250 | 106–150 | 41.4% (37.1–45.7%) |

Both incumbent champions retained their places. The 1v1 result was inconclusive. The Buddy parent won significantly more often on the paired deals (two-sided p = 0.000195).

A separate worker-count test used the same decisions, with 12 games in flight per worker. Three workers per format took 22.63 seconds per update, five took 21.51 seconds, and six took 24.26 seconds (medians of two runs each). The adaptive trainer starts at three and can grow to five. At five, the training PC retained at least 3.32 GiB of available system RAM in these runs.

The final production code, including stricter checks for incomplete frames and invalid training metrics, repeated the workload in 21.94 seconds. It reproduced all 49,001 accepted game actions, 6,885 greedy evaluation choices, trained weights and optimizer state. Peak GPU memory use across the system was 5,417 MiB.

To compare another implementation on this machine, use a new output directory and select the baseline revision. This command runs complete training updates against copies of the champion checkpoints and ordered deck pools.

```powershell
& 'D:/Programs/Miniconda3/python.exe' scripts/dual-throughput-benchmark.py --ref 1e8627b57ecca7d7fb9cc20316a3934019b6e077 --output 'D:/OP-Sim-Game/training/benchmarks/my-comparison' --model-version Opai20261204v1.0
```

The benchmark captures a native batch, then repeats its decisions in both implementation orders. It checks the accepted game commands, model inputs, greedy evaluation choices and fitted checkpoints before reporting a matched speedup. It also trains fresh candidates with ordinary stochastic self-play. Only those native candidates receive the versioned model filenames. A separate, seat-swapped comparison measures their playing strength.

To run that strength comparison, use the same benchmark directory and register a fresh seed before playing any comparison games. The defaults are 128 paired deals and four rules workers per format. The evaluator checks the candidate against its registered parent and stores the assignments, results and complete game transcripts in `strength/`. The live trainer manages champion promotions separately.

```powershell
& 'D:/Programs/Miniconda3/python.exe' scripts/dual_native_strength.py 'D:/OP-Sim-Game/training/benchmarks/my-comparison' --prepare --seed 'my-comparison-held-out-v1'
& 'D:/Programs/Miniconda3/python.exe' scripts/dual_native_strength.py 'D:/OP-Sim-Game/training/benchmarks/my-comparison'
```
