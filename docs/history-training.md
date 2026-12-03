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

At the end of the timed session, the local supervisor compares each promoted champion with its own starting model on 32 fresh pairs. These games are held out of training and promotion. Identical checkpoints skip the comparison. The report is `final-evaluation.json` in the run directory. To repeat or resume that exact exam, run `python scripts/dual_history_final.py RUN_DIRECTORY` using the CUDA Python installation.

## Buddy attack-target calibration

Buddy OPAI can learn a preference between two opposing Leaders after choosing to attack with a particular card. When exactly one opposing Leader has Life, an undefended hit against the empty Leader does no damage. Both opponents can block or counter. The calibration applies when the attacker can reach the other Leader’s public power. It skips unreviewed card effects, indistinguishable copies of an attacker, and positions where both Leaders have zero Life. When sampling, both targets remain possible and the combined probability of attacking either Leader stays constant. Greedy evaluation preserves the model’s original choice of attacker or other action.

The fitted coefficient is in `data/training/calibrations/buddy-leader-target-v1.json`. The trainer can seed it into a Buddy challenger by loading it with `history_policy.load_buddy_target_calibration` and passing the result as `buddy_target_prior` to `fit_candidate`. The loader verifies the founder, rules, card database, feature schema and deck pool. Subsequent self-play and PPO fitting use the same adjusted probabilities. The fitted coefficient, weights and optimizer moments survive a checkpoint save and reload. Promotion still requires fresh paired games.

To stage that experiment for a matching campaign, copy the calibration to `RUN_DIRECTORY/buddy/challenger-calibration.json` before starting or resuming the trainer. The next newly fitted Buddy challenger inherits it. The current self-play champion serves every seat until a challenger earns promotion.

The calibration used 24 archived matches and was checked against 12 other matches grouped by tournament pairing. It preferred the damageable Leader on 99.3% of 277 eligible held-out comparisons, up from 59.6%. Against the frozen Buddy founder on 22 supported deck lists, it won 39–9, 37–11 and 33–15 on three separate sets of 24 paired deals. The third set was scheduled after the first two passed a predefined score threshold. The production checkpoint reproduced all 48 game transcripts in the first set. These comparisons measure the calibrated policy against this founder. The end-of-run exam uses separate deals and the final promoted weights.
