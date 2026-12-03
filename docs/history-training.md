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
