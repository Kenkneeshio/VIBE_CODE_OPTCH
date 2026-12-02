# Roger training scorecard

These 30 measurements serve four decisions: qualify a release on unseen deals, find positions worth replaying, check that the learner received adequate coverage, and diagnose training or representation failures. Evaluate each controller with normal player visibility. Keep any retrospective hidden-hand analysis out of its input.

## The first five to act on

1. **Branch loss rate (#5).** Save the deal and decision when the played move loses and a legal alternative wins on the same continuation. Replay other hidden-card samples before assigning a strong preference. A single continuation is evidence for a replay, not proof that the move was always wrong.
2. **Zero-Life rescue declined (#6).** Find passes on a hitting Leader attack when a legal single counter could clear the attack. Verify the resulting defense through the rules engine. The single-counter detector misses some multi-card saves and replacement effects.
3. **Modeled lethal converted (#15).** Inspect missed finishing attacks. The diagnostic uses the actual hidden defending hand retrospectively and the Roger defense model. It must never become an input to a standard-visibility player.
4. **Single-card counter economy (#9).** Compare the counter spent with the smallest sufficient option. Replay apparently inefficient choices when the smaller card is a valuable combo piece.
5. **Roger sequencing (#20 and #21).** Focus on reaching ten DON!! and enabling Double Attack before committing a Leader swing. Keep examples from both seats and from turns where the usual sequence loses.

## Measurement definitions

An opportunity is one qualifying decision. Report the raw count alongside its rate. Missing opportunities have an undefined rate. Repeated windows in one game are correlated, so strength comparisons use whole deals as independent units.

| # | Measurement | Definition | Use |
|---:|---|---|---|
| 1 | Paired engine win rate | Games won / completed engine benchmark games | release |
| 2 | Going-first win rate | Wins going first / completed games going first | release |
| 3 | Going-second win rate | Wins going second / completed games going second | release |
| 4 | Gain over starting model | Candidate wins minus baseline wins / matched seat-swapped deals | release |
| 5 | Branch loss rate | Played move lost / decisive paired alternative continuations | replay |
| 6 | Zero-Life rescue declined | Passes / hitting Leader attacks at zero Life with a sufficient legal printed counter | replay |
| 7 | Unnecessary counter spend | Counters after defender already leads / counter uses | replay |
| 8 | Counter target accuracy | Counters targeting the attacked card / targeted counter uses | replay |
| 9 | Single-card counter economy | Minimum sufficient symbol spent / symbol counters with a sufficient single-card option | replay |
| 10 | Blocker conservation | Passes / blocker offers on attacks already below defender power | replay |
| 11 | Attack power threshold | Attacks reaching displayed target power / graded attacks | context |
| 12 | Roger opening curve | Keeps with ramp and payoff or redraws of five expensive cards / such graded opening hands | context |
| 13 | Search hit taken | Successful keeps / search resolutions with an eligible hit | context |
| 14 | Rush pressure used | Fresh reachable attacks taken / those attacks plus turns ended while one remained | context |
| 15 | Modeled lethal converted | Finishing Leader attacks / graded attack-or-end decisions with a modeled forced win | replay |
| 16 | DON!! on an available attacker | Attachments to ready legal attackers / graded attachments without printed DON!! effect | context |
| 17 | Event prerequisites available | Condition and resource checks met / graded Scrap and Divine Departure plays | context |
| 18 | Counter Event reserve | Reserve preserved / graded low-Life decisions to retain or spend final DON!! backing Scrap | context |
| 19 | Optional ramp taken | Free one-DON!! gains taken / eligible offers | context |
| 20 | Roger ten-DON!! sequencing | Ramp before Leader swing / graded nine-DON!! swing-or-ramp decisions | replay |
| 21 | Newgate before Roger attacks | Newgate played first / graded swing-or-play windows | replay |
| 22 | Double Attack pressure | Leader targets / graded Roger attacks with Newgate and two or more opposing Life | context |
| 23 | Named combo setup | Payoffs with enabler on field / graded named-combo payoff plays | context |
| 24 | Oden and Buggy ramp setup | Plays with attached DON!! / graded Oden or Buggy plays with DON!! remaining in deck | replay |
| 25 | Pressure on opposing Newgate | Power-reaching attacks / attacks targeting rested opposing Newgate | context |
| 26 | Decision coverage by game stage | Multi-choice decisions in turns 1â€“4, 5â€“8 and 9+ / all sampled multi-choice decisions | sampling |
| 27 | Replay agreement | Sampled games reproducing every command, actor and winner / sampled games | integrity |
| 28 | Position-value calibration | Mean squared error of predicted win probability on held-out decisions | learning |
| 29 | Policy change per decision | Mean held-out KL divergence of updated policy relative to frozen behavior policy | learning |
| 30 | Indistinguishable decisive alternatives | Decisive branch pairs with identical encoded inputs / decisive pairs | engineering |

## How to steer training

Use verified tactical failures and repeated gaps in opportunity coverage to choose extra training deals. Keep a representative random sample alongside difficult cases. Deduplicate by deal and decision, retain the action menu and outcome, and keep all sibling branches on the same side of the training/validation split. Re-evaluate on fresh ordinary deals.

Treat resource spending, attacks, combo completion and search choices as context. Direct rewards for those counts can encourage attacking a poor target, wasting DON!!, or playing a combo that loses the game. A model can also hold a nonzero calibration error while making good decisions. Use calibration and policy divergence to diagnose training stability, not as standalone proof of stronger play.

## Initial replay sample

The following counts come from 32 evenly spaced round-15 games per track. On the self-play track both seats contributed decisions; on the engine track only the neural seat did. The opportunity counts differ, and these are training-position diagnostics rather than final-checkpoint benchmarks.

| Opportunity | Self-play | Engine play |
|---|---:|---:|
| Branch loss rate | 1/2 | 3/9 |
| Zero-Life rescue declined | 0/65 | 0/33 |
| Single-card counter economy | 253/255 | 111/111 |
| Modeled lethal converted | 29/31 | 13/14 |
| Event prerequisites available | 41/58 | 16/18 |
| Oden and Buggy ramp setup | 36/41 | 29/29 |
| Roger ten-DON!! sequencing | 0/1 | 0/6 |
| Newgate before Roger attacks | 35/36 | 19/19 |

For example, event prerequisites were present on 41 of 58 graded self-play decisions. Review the other 17 before assigning a penalty. The zero-Life detector saw no declines in 65 qualifying self-play windows. Additional uniform examples of that exact pattern have lower priority than verified missed finishing attacks or an under-sampled sequencing window.

Run the scorecard with `node scripts/neural-scorecard.mjs TRACK_DIR ROUND_DIR BENCHMARK_JSON BASELINE_JSON OUTPUT_JSON SAMPLE_COUNT`. The benchmark inputs must refer to the same deals, layout and engine. The output records the behavior checkpoint separately from the benchmark checkpoint and includes sample deal IDs for replay.

## Version history and the external teacher benchmark

Open [Model performance](/opai-history.html) on the game server. Each point identifies one saved playable neural checkpoint by SHA-256. Identical files from several rounds share a point. The checkpoint search also matches the individual round paths. Parallel training branches are ordered by their earliest saved copy. The fixed Astra exam compares 713 decisions from ten verified replays across the three supported action encoders. It is a retrospective diagnostic for early Roger specialists. The catalog warm-up excluded those ten games from imitation. Live wins require completed matches attributed to the same hash.

The graph exposes the training scorecard, fixed-exam tactics, external match outcomes, PPO validation statistics, and engine comparisons. Selecting metrics with different units normalizes each line across its own observed range. The inspection panel always reports the raw value and sample size. The recorded scorecard retains its original cohort and assigns release measures to the benchmark hash and behavioral measures to the rollout hash. New catalog training runs refresh the history locally every two minutes when rounds advance.

From a full training checkout, run <code>python scripts/plot-astra-progress.py</code> to rebuild. Previously published version measurements remain in the ledger if older private weights are removed. To render the graph directly from that ledger, use <code>python scripts/plot-astra-progress.py --render-only</code> to render the published measurements.

The DeepSeek Flash series keeps r120 fixed across 30 paired mirrors. After byte-for-byte checkpoint verification and deterministic replay, 24 games supply training decisions and six supply a separate DeepSeek exam. Both seats of the same deal stay together. Each of the three leaders contributes a held-out deal. The local GPU fits a candidate on the combined training examples and reports changes on both teacher exams. The benchmark opponent uses OpenRouter; extraction, fitting, scoring and spectator updates run locally.

The live game dialog reads an allowlisted spectator projection of the committed board. Open the private Tailscale scoreboard and select **Watch** to follow the current turn, player, phase and action log. For a finished table, **Replay game** starts at the opening move. Pause or drag the move slider to inspect a decision. The private scoreboard uses HTTPS port 8443 and the full game uses 9443 on the host’s Tailscale name. Keep Tailscale connected on the phone and the host awake when watching over cellular.

### Karoo mirror benchmark

Open [Karoo tables](/deepseek-benchmark.html?cohort=karoo&watch=live) for the four matchups. Every table uses the OP18-001 preloaded list and the same frozen r120 model. Both seats start with the same shuffled card order. The 30 engine games and 30 DeepSeek Flash Low games use 15 deals with swapped controllers. Astra 6.2 Medium plays both seats on five of those deals. The 30 self-play games use 30 different deals because swapping identical deterministic models would repeat a game. Model A and Model B identify the two controllers for reporting. The engine uses its normal hidden-information settings.

Completed games carry the deck manifest, controller identity, ordered actions and terminal result. Local games regenerate both policies' choices during verification. Remote games verify the logged opponent action against the rules menu and regenerate every local model decision. Shared deals stay together across opponents. The Karoo teacher fit uses 24 DeepSeek games and eight Astra games. Six DeepSeek games and two Astra games form the withheld Karoo exam. Local self-play and engine games enter the match corpus with their controller labels.


### Automatic Karoo challenger training

At the end of a Karoo-only catalog run, the trainer freezes its holdout candidate and runs the local disagreement review, preference fit, conditional size comparison, fresh mirror and three-leader exams, deterministic verification, and report publication. This stage runs after the timed self-play period. The replay curriculum currently uses the recorded OP18-001 DeepSeek list. Other leader pools finish with their usual engine holdout.

Each run stores its outputs and completed stages in its own `counterfactual` directory. The training monitor links to the latest published exam. Use the trainer's existing `--resume` option to resume an interrupted stage or backfill a finished run. Isolated `--no-publish` runs write their own local preview.

A challenger qualifies to seed future Karoo-only training if it wins the 100-deal paired mirror exam at two-sided p < 0.05 and matches or exceeds the baseline win count in every breadth matchup. Replacing an existing seed also requires defeating that seed when the exam baseline differs. Replay warm starts take precedence. Gameplay releases and paid evaluations have separate controls.
