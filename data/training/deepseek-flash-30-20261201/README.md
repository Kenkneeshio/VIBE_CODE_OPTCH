# DeepSeek Flash mirror benchmark

The frozen r120 checkpoint plays 30 games against DeepSeek Flash through OpenRouter and the local OpenClaw gateway. The schedule pins the model, checkpoint and SHA-256 of the original Astra Medium pregame brief. Roger, Franky and Nami get five independent deals each. Each deal is played again with controllers swapped. Both seats start with the same deck order. DeepSeek runs at low effort and gets one position per stateless request, using the same references, compact player view, legal menu and decision prompt as Astra.

## OpenClaw options

| Role | Operation |
| --- | --- |
| Opponent | The dedicated `opai-benchmark` agent submits a legal action index, a public tactical note and short- and long-term goals. The game validates the action before committing it. Inference runs through the Windows Companion gateway with the configured OpenRouter credentials. |
| Scorekeeper | Read `public/deepseek-live.json` for scores, first player, turn, action count, provider receipts and reported cost. The local supervisor produces the data without model calls. |
| Replay auditor | Run the verifier below after the series. It replays every revision, checks the legal action and reproduces the frozen model's choices locally. |
| Optional coach | After a game, give OpenClaw a completed replay and ask it to flag three high-impact positions with the revision, public board evidence and strongest legal alternative. Keep generated notes in a separate file for review. Coaching is opt-in and uses additional inference. |

From the repository root, use the project's training Python with `psutil` and `filelock` installed.

```powershell
python scripts/openrouter-series.py
node scripts/verify-neural-astra.mjs deepseek-flash-30-20261201
```

The supervisor attaches to the existing series or resumes its journals after a recoverable interruption. It stops on persistent provider or replay errors. On this Windows host the configured agent workspace is the `OPAI-Benchmark` folder in Public Documents. The stateless CLI reads temporary game positions there. Provider secrets stay with the managed gateway.

Open `/deepseek-benchmark.html` on the game server for the live scoreboard. Private journals in `runtime/benchmark-journals` retain committed moves and provider receipts. Completed games produce compressed replay files, and the final capture produces `results.json`. The training importer labels DeepSeek as a distinct external source and groups both uses of a deal into the same split.
