# Roger mirror strength rubric

This report grades a decision against legal alternatives from the same position. It covers the Roger list and the simulator rules used for these recordings. It is a diagnostic score. Neither player receives points for winning the recorded match.

| Dimension | Weight | Signal in the position |
| --- | ---: | --- |
| Defense | 25 | Remaining Life, printed counter in hand, payable Scrap counter events and active Blockers |
| Attacking pressure | 25 | Power of the Characters on board and the presence of Edward Newgate, who enables Roger's Double Attack |
| DON!! development | 20 | DON!! deployed from the ten-card pile, including attached and rested DON!! |
| Hand resources | 15 | Hand size and counter reserve. Counter contributes here and in defense because it is both a consumable resource and an immediate defensive option. |
| Tactical conversion | 15 | A projected win, loss, or still-live position. A tied ongoing position receives half credit in this component. |

## How a move is scored

1. Restore the authoritative state immediately before the move. Exclude forced moves.
2. Compare up to six commands. Include the executed move and the frozen v6.8 policy choice, then sample the remaining legal action types and commands in deterministic order.
3. Run the commands from independent snapshots with identical continuation controllers. Measure the five dimensions immediately, after eight further decisions, and after eighteen. Carry terminal states forward. Each checkpoint has equal weight. Score each dimension relative to the opponent, with bounded values so a full board of small Characters cannot dominate.
4. Map the chosen command's weighted value to its position between the worst (0) and best (100) tested alternatives. Exclude a position when the tested alternatives differ by less than one raw point. Keep the raw gap, executed command and best tested alternative in the per-game rubric file.
5. Average eligible decisions within each phase of each game, then average games. Turns 1–2 (opening), 3–4 (development), and 5 onward (closing) receive one-third each. Thus a chain of last-turn counters cannot outweigh an entire opening. Track first player, number of eligible decisions, first threat, first ten DON!!, Newgate timing and opening redraw separately.

The pilot contains 411 scored OPAI decisions and 409 scored Astra decisions. The two players saw different states. The scores indicate where to investigate and do not by themselves identify the cause of the result. Cheap search, printed power, static Blocker recognition and an eighteen-action continuation approximate play. They can undervalue delayed effects, search targets and alternative lines beyond the sampled menu. Full-game keep/redraw projections in the trajectory file are a separate check under local controllers.

## Evaluating a change

Freeze the candidate and keep training seeds separate. Compare policies on identical unseen positions in each phase, report changed actions and raw utility differences, and resample by shuffle seed. Check full games using seat-swapped pairs. A replay-specific fix needs independent evidence that it changes useful decisions beyond its original position. Report any phase regression alongside the average. Use final wins, stalls, rule violations, and verified terminal tactics as additional checks.

For a future Astra rematch, freeze one OPAI version, deck list, difficulty, visibility settings and rubric for the series. In the developer simulator select identical starting deck order and alternate first player. Use two games per seed. Each seat receives its own card instances in the same order and matching randomization on a redraw. If one seat redraws or chooses a different search, subsequent draws can diverge through normal game rules. Archive the actions and notes and evaluate both controllers after the series. Keep adaptive training separate from this fixed-version comparison.

## Deck-specific coaching rubric

The Roger dashboard supplements the continuation score with 27 tactical checks. Each entry records the actor, turn, revision, criterion, and whether the condition was met. Passing a check identifies a line consistent with the deck plan. An alternative can still be preferable because of a trade-off. Count only recognized opportunities and display the denominator. A missing opportunity earns no points. Uta discount, Nekomamushi removal eligibility and Newgate reveal availability are context indicators with zero weight because playing those cards for their bodies or other effects can be correct.

Each adaptive game receives two opportunity scores per seat. The frozen score uses the original category weights. The adaptive score uses weights established before the game. Within a phase, average each applicable category over its observations and weight its mean. Average the three phase scores equally. If any phase has no applicable graded category, omit the overall score. These scores and the continuation rubric measure different things.

After the replay reaches a winner, update the cumulative OPAI counts and archive a rubric snapshot paired with the next engine version. For each scored category, multiply its base weight by one plus 0.25 times cumulative misses divided by eight plus cumulative observations, then normalize the scoring weights to 100. This gradually increases coaching attention where OPAI repeatedly misses a condition. The next trainer compares the same checks on both candidate commands. A positive weighted difference may break a tie between two locally winning continuations. Ordinary rollout and executable-action checks still apply. The chronological backfill grades the past ten games without changing their archived policies.

Run `node scripts/backfill-roger-rubric.mjs` to rebuild the history from local recordings. The adaptive trainer runs the update after each completed training game. Fixed-version benchmarks retain their pinned policies. The public developer dashboard links to the per-category results and version history.
