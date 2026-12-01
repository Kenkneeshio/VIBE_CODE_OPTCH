# Learning from played matches

The hybrid trainer imports finished simulator games at the beginning of each round. A game that finishes during a round is eligible at the next refresh. A single-round run takes one snapshot. Reopening a saved game continues its recording. Closing a tab, disconnecting, or creating a new game leaves an unfinished recording without a terminal label.

| Game source | How it reaches training |
| --- | --- |
| Main catalog table, web and API | The server journals accepted moves transactionally with the match revision. The importer restores the original deal and replays the recording. |
| Buddy Battle and legacy two-table Store format | The importer uses the recorded ruleset and assigns the team result to each acting seat. |
| Human starter practice | The server records the public board before every human move and every automatic bot response. A confirmed win or forfeit supplies the outcome. |
| Browser preload, variant and starter AI exhibition | The browser saves the replay in IndexedDB. It uploads a completed match to the simulator's own server and retries on reconnection. The importer reconstructs the seeded game, verifies each move and checks its reported winner. The owner can inspect accepted browser recordings through the recordings API. |
| MCP and developer batches | MCP journals accepted moves. Developer logs supply the original seats, deck lists, seed, options and ordered decisions. Each completed round is eligible independently. |
| Historical Astra recordings | Supported archived formats are re-created from their original deals and checked against their recorded results. |
| Neural self-play and model versus engine | Their native rollout dataset stores complete ordered replays and the behavior policy probabilities needed for PPO. The audit rebuilds legal menus, sampled choices and pre-action public boards. Frozen benchmark games remain an evaluation set. |

A replay, demonstration or second viewing of an existing match does not create an additional result. Existing incomplete, unsupported and inconsistent captures are counted in the import report. Starter recordings made before pre-action capture was introduced need compatible observations before they can supply training examples.

## Where the outcomes go

1. Every eligible completed match contributes a sequence of public board observations to a shared neural value predictor. Each observation describes the acting seat, turn and phase, public resource and board counts, and team context. Its target is the acting seat’s final result. Both seats of one deal, and swapped replays sharing its seed, stay together in the split. Each match has equal weight during fitting. Validation reports mean per-match Brier score, with lower values indicating more accurate probabilities.
2. Each new Roger rollout includes the same public board representation. PPO tests a fixed blend of the frozen simulator predictor and its own critic against its critic alone on out-of-fold training deals. It uses the blend only when the mean game-weighted Brier score improves. Any shared deal between the live corpus and the rollout disables the transfer. Held-out rollout games remain available for evaluation. The gate decision and both scores appear under `valueBaseline.simulatorPrior` in the lane's `ppo-metrics.json`.
3. Compatible winning human or declared Astra/Codex choices from the exact Roger mirror can also supplement the expert imitation lane. The trainer caps the number of live games and labels per round. It keeps independent deals together and retains the archived teacher corpus. Other decks and team play contribute outcome data. They have different legal action spaces.

## Inspect a refresh

From the repository root:

```powershell
node scripts/neural-game-corpus.mjs
python scripts/neural-game-value.py
```

Use the Python environment configured for the neural trainer. The command uses CUDA when available. The default data directory is `runtime`. Set `GAME_DATA_DIR` for a different data directory and `DATABASE_URL` for a configured PostgreSQL table server. Completed private training files and local weights are stored under `training/live-games/` inside that directory. The import report lists new, previously ingested, incomplete and unusable games. Content-addressed value checkpoints retain the dataset fingerprint and metrics. A hybrid run also stores its own import and value summaries in `result.json`.

The training pipeline runs locally. It makes no Astra requests. Browser sync posts only to the simulator's own origin. The shared public-board corpus omits account identifiers, raw messages, tactical notes, private hand contents, life identities and draw order. The separate Roger expert lane uses the normal acting player's observation, including its own hand. Raw owner-accessible game journals remain separate from the derived training files.
