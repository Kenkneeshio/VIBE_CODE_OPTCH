# OPAI replay challenger · December 2, 2026 · experiment 1

The 38,861-parameter challenger initialized from r018. It passed the r018 gate. Round 392 retained its place. This experiment used local simulations and archived decisions. It made zero provider requests.

| Frozen opponent | Karoo mirror wins | Better / tied / worse deals | Paired two-sided sign test | Transfer wins, challenger / reference |
| --- | ---: | ---: | ---: | --- |
| r018 | 129 / 200 | 36 / 57 / 7 | 0.000009 | Yamato 18/17, Nami 11/7, Franky 22/20 |
| r392 | 107 / 200 | 22 / 63 / 15 | 0.324 | Yamato 17/16, Nami 15/16, Franky 24/22 |

Each mirror gate used both seats of 100 fresh shuffled deals. Each transfer matchup used 12 fresh deals with seat swaps. The challenger and reference both piloted Karoo against the same opponent. Eligibility requires a paired advantage against both frozen policies and no decrease in wins in any transfer matchup. [Gate results](promotion.json)

## Replay lessons

We branched 113 disagreements from 13 recorded deals, including 57 Astra choices and 56 DeepSeek choices. Each alternative received the same 12 sampled hidden worlds and played to a terminal result under the frozen local continuation policy. The archived outcomes include Leader pressure, minimum remaining Life and counter usage. A preference qualified for fitting with at least three net wins and at least 75% agreement among the pairs whose outcomes differed. Seventeen training positions qualified. The recorded action was favored in nine and the local choice in eight. Validation and audit used separate whole deals. The two deals from the latest Astra benchmark remained on the audit side. [Replay examples and features](review.json.gz) · [Fit results](fit.json)

## Search and rules

The new search tracks each seat’s remembered deck order and publicly revealed opposing hand cards. It skips positions with unsupported private information. At the expanded limits it searched 631 positions in 200 games. The previous implementation searched 72. The small and expanded budgets each won 84 of 200 against r392 in the card-aware search experiment. This comparison used a different checkpoint from the replay challenger. [Search results](search.json.gz)

The interrupted round was reconstructed from its original field, checkpoint and policy seed. All 384 games finished, and all 184 previously recorded outcomes and game lengths matched. Deal 292 finished at action 160 after the opponent could legally return a card to the bottom of their deck. [Per-game hashes and outcomes](round19.json.gz)

## RTX 3090

Pinned staging buffers, binary score responses, bounded request queues and stage timings are active in the offline scorer. FP64 is the training default. Set `OPAI_SCORE_PRECISION=fp32` to try FP32 evaluation with a near-tie reference check. A four-run comparison alternated CPU and GPU branch scoring while keeping primary inference on CUDA. All runs reproduced the same moves, outcomes and branch labels. On this 32-game, four-worker workload, CPU branch scoring averaged 8.65 seconds and CUDA branch scoring averaged 8.79 seconds. GPU branch scoring is available through `OPAI_GPU_BRANCHES=1`. The worker timing totals include overlapping games and waits. [End-to-end profiles](rollout-profile.json)

A separate CUDA differential audit matched 47 DON!! attachments, 73 attack declarations and 14 ordinary turn draws against recorded CPU transitions on selected fields. Complete card effects and authoritative state transitions still run on the CPU. [Transition audit](gpu-transitions.json)

## Reproduce

Run from the project root with the CUDA-enabled Python environment. Give each new run its own directory. Resuming the same directory retains the frozen candidate and exam seeds. Karoo-only and all-card training invoke the gate during post-training.

```powershell
python scripts/astra-gap-workflow.py --work runtime/training/my-astra-gate
python scripts/profile-rollout.py --work runtime/training/my-rollout-profile
python scripts/gpu-transition-audit.py
node scripts/karoo-gpu-arena.mjs limits
```

The checkpoint digest and exact benchmark seeds are in the promotion report. The challenger weights and per-deal gate outcomes are available for independent inspection. [Challenger weights](challenger.json.gz) · [r018 deals](r018-arena.json.gz) · [r392 deals](r392-arena.json.gz) · [Input fingerprints](inputs.json)
