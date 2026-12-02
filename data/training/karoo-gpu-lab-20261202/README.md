# Karoo on the RTX 3090

Round 392 stayed ahead of both experimental policies. The compact network won 72 of 200 fresh mirror games, or 71 with search. The card-aware network won 78, or 77 with search. All four configurations also won fewer games than round 392 against Yamato, Nami and Franky. The experiment used local compute and replayed existing Astra and DeepSeek decisions.

[Measurements and checkpoint hashes](results.json) · [Every game outcome](arena.json) · [Full action replays](exam-replays/) · [Replay verification and decision disagreements](replay-verification.json)

## What was tested

- Both networks started with round 392's action scorer. The compact candidate fine-tuned it and added a win prediction head. The larger candidate kept its original scores as a frozen starting point, then learned score adjustments using card identities, public zones, cost, power, counter, attached DON!!, rest, status counts and the cards referenced by a move.
- The training set came from 130 completed match replays across 45 distinct deal seeds. The split kept both seats and all controllers on a deal together. The fit used 33 deals and validation used 12. Training cycled through every fit position in batches of up to 192. Both models received about 30 seconds of optimizer time on the same GPU. Validation selected the checkpoint for each architecture and then the compact model as the primary challenger.
- Search compared the top two choices on four identical sampled deals per choice. It rebuilt unknown hands, Life and deck order from open deck lists and the acting player's view. It skipped positions after private selections or deck manipulation that the sampler could not reconstruct. Replay training used terminal outcomes. During play it evaluated at most two close decisions per game with six subsequent decisions per branch and a win prediction at the cutoff. A runner-up needed an estimated advantage greater than 0.035 to replace the first choice.
- Each configuration piloted Karoo against frozen round 392 on 100 fresh shuffled mirror deals, playing once from each seat. Against each other leader, all four configurations and round 392 piloted Karoo across the same 12 two-seat deals. Each opponent used round 392. All 1,160 replays were checked against the simulator and expected winner.
- The promotion test required the preselected challenger to win the mirror with two-sided paired sign-test p below 0.05 and match or better the reference win count against every breadth opponent. It missed both conditions. The paid pilot did not run.

## Reproduce or run another experiment

With the game's catalog engine built, use Node.js 24+, NumPy, filelock and a CUDA-enabled PyTorch installation. Set `OPAI_EVAL_PYTHON` to the Python executable for that environment if needed.

```sh
npm run train:karoo-gpu
```

Each new run gets a distinct set of exam deals and output directory. To reconstruct the original deal schedule and repeat its checks, use:

```sh
npm run train:karoo-gpu -- --run-id v1 --seconds 30
```

Stages can also be run separately with a shared run ID. The sequence is `bench dataset train arena verify report`. Optimizer steps within a wall-clock budget can vary with GPU speed or other activity. The archived PyTorch weights identify the exact policies evaluated here. Copy the archived checkpoints and `fit.json` into the matching runtime directory to replay the policy comparison from those weights. Each compressed exam file stores the deal, controller assignment, simulator command for each move, winner and the alternatives considered by search. Keep exam games separate from fit data.

The full-game throughput test runs 256 games per CPU or GPU configuration, including rule execution, legal move generation and feature encoding. Reported games per hour extrapolate from the measured elapsed time. Device-wide memory readings include other GPU clients. PyTorch reports the model process's peak allocated training memory separately.
