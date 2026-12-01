# Local neural training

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
