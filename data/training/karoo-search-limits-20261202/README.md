# Card-aware search limits

Both configurations used the same frozen card-aware checkpoint against round 392. Each piloted Karoo from both seats on 100 fresh mirror deals. All 400 action logs reproduced their winners on replay.

| Setting or result | Original | Expanded |
| --- | ---: | ---: |
| Candidate moves | 2 | 3 |
| Sampled deals per candidate | 4 | 8 |
| Future decisions per branch | 6 | 12 |
| Searches allowed per game | 2 | 6 |
| Decisions searched | 50 | 72 |
| Choices changed | 12 | 23 |
| Wins out of 200 | 80 | 81 |
| Seconds inside search | 3.69 | 25.11 |

Across 100 matched deals the larger budget did better on three, tied on 94 and did worse on three. The two-sided paired sign test gives p = 1.0. The existing private-history guard excluded 4,776 of 4,954 main-phase choices in the expanded run. It conservatively stops search after a selection or card manipulation that might leave known information outside the current observation. Tracking what each player learned would let a future sampler retain that information and search more often.

To reproduce, set OPAI_EVAL_PYTHON to a CUDA-enabled Python interpreter and run `node scripts/karoo-gpu-arena.mjs limits` from the project root. The paired results and compressed action logs are written under `runtime/training/karoo-budget-pilot-v1`.
