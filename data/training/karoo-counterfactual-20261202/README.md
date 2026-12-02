# Karoo disagreement experiment

The frozen baseline is round 392 of the independent-shuffle Karoo run. The separate 50-game batch evaluation remains held out. The review uses the original 30 Karoo DeepSeek mirror replays. An eligible position has a genuine DeepSeek choice that differs from both the logged local suggestion (reconstructed when necessary) and the frozen baseline. Categories are opening (first two turns), defense (acting outside your turn), attack (at least one proposed move is a declared attack), and setup (remaining own-turn choices).

Twenty-five positions per category were selected by a deterministic hash before looking at branch outcomes. Each position keeps the actual hands, Life, deck order, and the previous two committed moves. Both proposed actions play to a legal winner 12 times, using the frozen baseline on both sides after the first action. The deterministic exploration stream is keyed by position, repeat, seat, and decision count. These trials measure outcomes under local continuations on the recorded deal.

The preference fit uses the difference in paired wins, with higher weights for clear preferences and categories with recurring local losses in the fit split. Both seats of a deal stay in one split. The untouched position audit and fresh gameplay exam are separate. The wider network starts from a function-preserving expansion. Selection uses inner validation before opening the gameplay exam. The export is an experimental, playable policy; it does not replace the game default.

The mirror exam swaps controllers on 100 fresh deals. The breadth exam uses 12 fresh deals per opposing leader. Each policy pilots Karoo on both sides against the same frozen policy playing the opposing deck. Both policies see exactly the same seat/deal assignments. Paired sign tests omit ties; breadth results are exploratory.

## Reproduce

From the game checkout with its catalog engine built, run:

```sh
node scripts/karoo-counterfactual.mjs review
python scripts/karoo-preference-fit.py
node scripts/karoo-counterfactual.mjs arena
node scripts/karoo-counterfactual.mjs verify
python scripts/report-karoo-counterfactual.py
```

Use the local PyTorch environment. The four-second optimizer budget can produce different step counts across hardware. The exact evaluated weights are archived here. To reproduce the gameplay exam without refitting, decompress the archived baseline and challenger into `runtime/training/karoo-counterfactual-20261202/baseline.json` and `challenger.json`. The report publisher also reads the eight-hour trainer's local status.

- `results.json` contains paired outcomes, model hashes, and the timestamped training update.
- `review-summary.json` contains every position, proposed action, lead-in, split, and paired winner.
- `arena.json` contains the individual seat and deal results for the gameplay exams.
- `fit.json` records both size trials and the held-out choice metrics.
