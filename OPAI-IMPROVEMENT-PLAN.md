# OPAI improvement plan

Baseline: 2026-11-28+#4. OPAI remains a deterministic local controller. Development starts with archived positions and small rules fixtures. Keep decks fixed while evaluating a policy change so deck edits cannot explain the result.

## Diagnosis

In the ten completed version +#1 mirrors, Astra made 83 attacks to OPAI's 52 and attacked a zero-Life Leader 19 times to OPAI's zero. OPAI played more cards (46 to 40) and used more Character Counters (43 to 20). In the earlier thirty mirrors, Astra had more Characters at 25 finishes. These observations point to how OPAI develops and preserves attackers over several turns. They do not establish that spending fewer Counters or attacking earlier is always correct. The six completed losses in the interrupted +#2 run are separate from the four unfinished games.

The +#4 DON!! fix changed seven of 421 late-game positions checked. It helps one narrow decision. The main-phase classifier compares four action types and excludes effect activation. Prompt generation can omit legal target combinations and returned-card orders. Improving the weights alone cannot teach an action that the controller never considers.

## Implementation order

| Order | Change | First acceptance test |
|---|---|---|
| 1 | Build a position suite from the turn **before** lost pressure. Save seed, deck revision, active seat, legal moves, public board, applied effects, original decision and expected outcome. Use small constructed fixtures for interactions absent in recordings. Separate engine errors, missing choices and poor decisions. | Same version reproduces the decision after save/resume. A fixture can accept several sound lines. |
| 2 | Fix action coverage in catalog-game.mjs. Generate alternative multi-target selections, dual-slot assignments, keep counts, return orders and optional payments. Expose a lazy candidate generator where full enumeration is too large; retain the complete manual/API command path. | For four eligible targets and exactly two unordered selections, all six pairs are reachable. Exercise a non-prefix pair, unequal slot restrictions, keeping zero, and choosing a different top card. |
| 3 | Give main-phase actions, effect activations, and prompted follow-ups one comparison point. Existing classifiers and card goals propose candidates. The rules engine validates legality, costs, once-per-turn flags, prohibitions and timing. Re-evaluate after a trigger, draw, block or state change. | On one fixture the best move activates a Stage; on another board with the same Stage it attacks first. A declined optional effect cannot generate a loop. |
| 4 | Add bounded deterministic turn planning. First compare short sequences through the next attack or effect payoff. Extend promising lines through end of turn. Score terminal wins first, then survival, remaining useful attacks, Life, ready blockers, counter resources, hand quality and next-turn development. Deduplicate equivalent states and cap work by node count with stable tie-breaking. | Water Seven Luffy considers funding the third DON!! for a second attack. ST12 Zoro & Sanji compares Character-first, Leader-first and holding the bounce cost. Each has a counterexample where the combo should be skipped. |
| 5 | Plan offense and DON!! together. Count who can attack now and next turn; include Rush, restand, Double Attack, blockers, DON!! return costs and Event reserves. Compare pressuring Life with removing a rested attacker, protecting a key Character, and developing a new body. | Choose between two viable attacks and one larger swing under different visible defenses. Account for triggers and Life gained by the opponent. Avoid replacing an attacker before it swings when the order matters. |
| 6 | Plan defense across the opponent's remaining attacks. Compare taking Life, triggering, blocking, Character Counters, Counter Events and Leader effects. Price the cards spent by their future use and the DON!! needed for Events. Distinguish a guaranteed save from a possible one. | A 7,000 attack against 5,000 needs more than +2,000. Save a blocker for the later attack in one fixture and use it immediately in another. Recognize when taking an early hit preserves a winning hand. |
| 7 | Expand card metadata from the current 136 profiles and 12 goals. Key by base card number. Record timing, prerequisites, legal targets, costs, effect duration, payoff, partner roles and opposing punishments. Derive reusable tags from effect schemas where reliable. Review exceptional cards by hand and report coverage by played deck. | Cover every card in the ten benchmark decks as generic, specialist or unsupported. Franky values a spare Stage as a Counter; Spandam compares a CP Life setup with keeping the card; OPAI considers Jabra's K.O. payoff before targeting it. |
| 8 | Add a public-information opponent model. Track revealed cards, visible trash, face-up Life, available DON!! and opponent hand count. Under the benchmark's open-list rules, estimate plausible Counters and triggers from remaining copies. Use fixed weighted scenarios and disclose uncertainty. | Changing only the hidden hand or face-down Life cannot change OPAI's decision. Revealing a Counter or spending the opponent's last active DON!! can change it. |
| 9 | Add opening and deck plans. Choose first/second and mulligan using the deck's DON!! curve, early plays, searches and matchup. Rank search, discard, bounce and Life targets by missing combo pieces, survival needs and duplicates. Recompute priorities after each reveal. | Two hands with the same average cost get different keep decisions when only one can execute the deck's opening. Keep a needed partner over a redundant high-cost finisher. |
| 10 | Integrate and measure. Keep stable API/MCP action IDs or version the representation when necessary. Log chosen move, competing line, immediate objective, projected payoff, uncertainty, policy version and node count. Apply the duel planner independently to each table in Store 2-on-2. Profile decision cost on the actual game server. | The same public position gives the same result across API, MCP and resume. No cross-table hand, blockers or DON!! enter the decision. Record p50/p95 latency, worst-case nodes and fallback frequency. |

## First milestone and promotion

Start with action coverage and three deck packages: Water Seven Luffy for attack sequencing, Franky for Stage timing and Counter opportunity cost, and Spandam for Life and target selection. For each, collect a missed opportunity, a defensive response and a similar board where the attractive combo is wrong. Add one contrasting Leader, Vegapunk, before generalizing attack-pressure scoring: its Leader cannot attack.

Score the suite by legal-choice coverage, missed guaranteed wins/saves, effective attacks generated, unused legal effects with demonstrable payoff, Counter cost for equivalent survival, and changes to expected next-turn attackers. Record denominators. Matching Astra's action is diagnostic; a different line can be equally good. Freeze whole games and whole deck matchups for evaluation, excluding them from rule tuning. Previously inspected recordings are regression material.

Only after offline fixtures pass, compare a frozen candidate against the previous version on paired seeds, alternating seats, with per-deck breakdowns and paired uncertainty estimates. Report regressions, stalls and timeouts separately. Keep 1v1 and team results separate. A future paid Astra comparison requires a separate decision; this plan starts no matches.

## Repository evidence

- [Match counts and final attacks](data/training/random-rematch-10/strategy-analysis.json)
- [Earlier replay decisions and disagreements](data/training/astra-tactics-analysis.md)
- [Late-game DON!! replay audit](data/training/opai-attack-budget-audit.json)
- [Current card goals](data/opai-card-strategy.json)
- [Implemented duel and team rules](RULES-AND-MECHANICS.md)

[100 implementation goals with offline acceptance checks](OPAI-100-GOALS.md)
