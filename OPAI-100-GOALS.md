# 100 implementable goals for OPAI

These are development tasks for the deterministic player. Some extend existing behaviors; each row specifies the next improvement and an offline acceptance check. The rules engine decides legality. The planner uses only the acting seat's information. No match runs are needed to start.

**First pull request:** implement 1, 2, 11, 21 and 22 together. Capture a real position, verify the candidate generator, and show the old and new choices side by side. **First playable milestone:** add 23, 31, 34, 41 and 71 to demonstrate a complete attack sequence. Numbers group related work; they do not imply that all 100 tasks block release.

## A. Establish what went wrong

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 1 | Reproduce a missed opportunity | Extract the last OPAI main phase before an Astra finishing turn, including the seed, revision and deck lists. | Restoring the fixture reproduces the recorded legal moves. |
| 2 | Compare two choices fairly | Fork a single snapshot, apply one candidate per branch, and keep the original snapshot untouched. | Changing branch evaluation order leaves both results unchanged. |
| 3 | Find where pressure disappears | Count ready attackers that can reach the Leader before and after each voluntary main-phase action. | Replacing a ready attacker reduces the count; playing a fresh non-Rush body does not increase this turn's count. |
| 4 | Separate missing moves from poor rankings | Record whether a reviewed move was generated, pruned, scored or rejected by the engine. | A missing target pair and a low-ranked legal pair produce different diagnoses. |
| 5 | Preserve the player's information boundary | Create a planning view with public zones, own hand, reveals and active modifiers. | Swapping two unseen opposing hand cards yields the same decision. |
| 6 | Capture changing power correctly | Store printed power, effective power, attached DON!! and modifier expiry separately. | A turn-only buff disappears after turnover in the restored fixture. |
| 7 | Identify forced actions | Exclude positions with one legal outcome from imitation and choice-quality metrics; retain them in the replay. | A forced pass increments the replay count but not the disagreement count. |
| 8 | Support multiple sound answers | Label fixtures with acceptable outcomes and forbidden mistakes, allowing equivalent card copies. | Either identical Counter copy passes the same test. |
| 9 | Test the opposite situation | Pair each tactical example with one changed fact such as enemy Life, blocker state or active DON!!. | A combo is preferred in one position and skipped in the paired position. |
| 10 | Keep a genuine evaluation set | Partition by entire game and matchup before fitting new parameters. Keep inspected positions in regression tests. | No revision of an evaluation game appears in its training split. |

## B. Give OPAI the choices the game allows

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 11 | Offer every legal target pair | Replace prefix-only selections in catalog-game.mjs with lazy unordered combinations. | Four eligible targets produce all six pairs when exactly two are required. |
| 12 | Respect distinct target slots | Enumerate assignments against each slot's restrictions and validate the complete assignment. | A Character eligible only for slot two never occupies slot one. |
| 13 | Handle “up to” correctly | Generate legal counts from minimum to maximum, including zero when allowed. | A harmful optional effect can resolve with zero targets; a mandatory effect cannot. |
| 14 | Choose cards to keep from a search | Enumerate valid keep sets up to the effect's actual maximum. | Iceburg can keep two eligible cards that occur late in the revealed list. |
| 15 | Choose the order of returned cards | Generate distinct permitted top/bottom orders and let the planner prioritize upcoming draws. | Two legal orders lead to different next draws in a known-deck fixture. |
| 16 | Compare payment sources | Generate alternative eligible cards or DON!! for a cost before scoring the resulting effect. | OPAI can pay with a redundant card even when a combo partner is listed first. |
| 17 | Compare activation with ordinary plays | Include Activate: Main candidates in the same decision set as play, attack, attach and end turn. | Thousand Sunny's activation can outrank a playable Character. |
| 18 | Preserve once-per-turn usage | Read consumed effect identity and source instance from engine state in every branch. | Restanding a source does not refresh an already-used once-per-turn effect. |
| 19 | Resolve trigger ordering deliberately | At simultaneous-effect prompts, branch on the orders the engine permits. | A legal search-before-discard line can see the searched card at the discard step. |
| 20 | Avoid optional-effect loops | Track unchanged state, source and declined optional effect across consecutive decisions. | Two copies cannot alternate free activations indefinitely; a meaningful state change permits reconsideration. |

## C. Compare sequences of moves

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 21 | Build a deterministic turn planner | Start from the current policy's move plus legal alternatives and advance each to the next meaningful decision. | Identical inputs and node budgets yield the same ranked lines. |
| 22 | Explain the difference between lines | Record the first differing move, resulting resources and estimated payoff. | A fixture reports “two live attacks versus one” with their powers. |
| 23 | Search through the payoff | Let setup actions continue through payment, target selection and first attack or draw. | Attaching the third DON!! to Luffy is evaluated through his attack, not just the attachment. |
| 24 | Detect immediate wins | Try legal Leader attacks and effect-damage lines before strategic heuristics. | A verified win outranks drawing cards for next turn. |
| 25 | Distinguish forced from plausible wins | Check legal visible replies and represent unknown replies as scenarios. | A possible Counter prevents a line from being reported as guaranteed. |
| 26 | Avoid repeated equivalent branches | Hash strategically relevant board state, including pending prompts, used effects and known deck order. | Interchangeable DON!! tokens merge; different known top cards remain distinct. |
| 27 | Bound search cost | Use a fixed node budget and retain the best completed legal line on exhaustion. | A full field with many target permutations still returns a valid move at the budget limit. |
| 28 | Re-plan after new information | Discard the planned continuation after a reveal, draw, trigger, block or changed target. | A newly revealed blocker changes the continuation without changing the earlier replay. |
| 29 | Compare end-of-turn exposure | Evaluate which attackers remain rested and what credible attacks return next turn. | OPAI can hold a valuable attacker when an unproductive swing exposes it to removal by battle. |
| 30 | Score future development | Estimate next-turn playable threats, usable DON!! and likely attackers after refresh. | At equal immediate pressure, a line that preserves a useful next-turn play scores higher. |

## D. Attack and allocate DON!!

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 31 | Fund multiple live attackers | Extend opai-attack-budget.mjs to compare attachment, payment and reserve across the whole attack sequence. | With one DON!! and attackers at 5,000 and 4,000 against 5,000, OPAI can threaten two hits. |
| 32 | Price the next Counter threshold | Score the extra defense required by effective attack power after each attachment. | The planner distinguishes an attack requiring +1,000 from one requiring +3,000. |
| 33 | Avoid futile swings | Require a plausible benefit when attacking below target power, including When Attacking effects. | A blank weak attacker stays ready; an otherwise identical attacker with a valuable attack trigger may swing. |
| 34 | Attack before replacing a body | Compare attacking then playing into a full Character Area with immediately replacing the same Character. | A ready expendable attacker gets its useful attack before replacement. |
| 35 | Time Rush plays | Include a newly playable Rush Character in current-turn pressure and subtract its play cost. | Playing Koza and attacking can beat attaching all DON!! to an existing attacker. |
| 36 | Sequence attacks around blockers | Compare weak-first and strong-first attacks under credible block/pass replies. | The preferred order changes when the opponent gains an active blocker. |
| 37 | Choose between Leader and Character | Score Life pressure, expected Counter use, removed future attacks and K.O. effects. | A rested valuable blocker is a candidate, but profitable enemy K.O. effects can reverse the choice. |
| 38 | Use Double Attack at meaningful Life totals | Project the engine's damage resolution and possible Life triggers. | Yamato's score differs against two Life, one Life and zero Life. |
| 39 | Spend rested DON!! when possible | Model effects that attach rested DON!! separately from ordinary active attachments. | Yamato can strengthen a Character without consuming active DON!! reserved for a play. |
| 40 | Account for DON!! return costs | Project the immediate effect and next turn's reduced resource curve after DON!! minus effects. | A Stage restand can be rejected when its extra swing does not justify losing the next play. |

## E. Defend across the whole opposing turn

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 41 | Compute the exact Counter requirement | Use effective powers and the rule that an equal-power attack hits. | Against 7,000 attacking 5,000, +2,000 is insufficient and +3,000 succeeds. |
| 42 | Pick a Counter combination | Search eligible Character Counter subsets, minimizing cards and strategic opportunity cost. | Two expendable cards can protect a critical partner when both lines defend successfully. |
| 43 | Evaluate Counter Events | Include active DON!!, extra costs, targeting and secondary effects in defensive lines. | An Event is available with its costs payable and absent otherwise. |
| 44 | Reserve defense for the next attacker | Estimate remaining attacks before spending the last blocker or premium Counter. | Block the later, larger swing when taking the first hit is survivable and stronger. |
| 45 | Choose when to take early Life | Compare losing Life, gaining the card, trigger potential and hand resources retained. | With identical hands, the preferred defense changes as later incoming attacks increase. |
| 46 | Choose Trigger versus hand | Compare the legal trigger's actual payoff with the card's value as Counter or future play. | A trigger with no useful target can be declined for the hand. |
| 47 | Avoid spending on unsavable battles | Verify a legal saving line exists before committing the first defensive card. | OPAI preserves its hand on an unsavable nonterminal attack unless the Counter has independent value. |
| 48 | Protect the right Character | Value a threatened engine, blocker or finisher by its next useful activation. | OPAI spends more readily to preserve an imminent restand engine than a spent searcher. |
| 49 | Model defense lasting the turn | Carry defensive Leader buffs across later attacks in the same simulation branch. | Nami's turn-long boost reduces projected later Counter costs. |
| 50 | Detect surviving lines at zero Life | Enumerate blockers, Counter Events and legal Counter chains before accepting lethal damage. | The only saving line is found even when it is not the first offered action. |

## F. Know the cards and the opponent

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 51 | Normalize alternate printings | Key strategy profiles by base card number and preserve print IDs for display. | Two alternate arts choose the same line under otherwise equal state. |
| 52 | Encode timing windows | Store timing, costs, target scope and expiry from validated effect schemas. | An On Play goal cannot fire as an Activate: Main action. |
| 53 | Separate conditional keywords from unconditional ones | Evaluate the granting condition against the board before assigning Rush, Blocker or other roles. | Koza's Rush prediction disappears when the Vivi condition is absent. |
| 54 | Track combo prerequisites by role | Identify enabler, payoff, payment and alternate partner separately in card metadata. | A second legal partner satisfies a role without hard-coding a complete deck list. |
| 55 | Identify opposing punishments | Attach play-around goals to visible enemy cards, including On K.O. and reactive effects. | Attacking Jabra is compared with attacking the Leader or using a non-K.O. answer. |
| 56 | Use known-card memory | Track cards publicly revealed and moved to hand, deck or Life; invalidate certainty when appropriate. | A revealed Counter is remembered until played, discarded or legitimately lost from tracking. |
| 57 | Estimate hidden defense | Under open lists, subtract known copies and estimate plausible Counter and Event ranges. | Estimates change after two premium Counters enter trash and never inspect the hidden hand. |
| 58 | Estimate opposing next-turn threats | Combine visible DON!! curve, board state and known deck contents into weighted threat scenarios. | Spending the opponent's DON!! changes which threats are affordable in the projection. |
| 59 | Distinguish evidence from rules | Store printed prerequisites separately from Astra examples and empirical preferences. | One unusual replay choice cannot overwrite a card's cost or timing. |
| 60 | Audit metadata coverage by deck | Classify each card as generic, specialist or unsupported and list dependencies. | A deck report identifies unmodeled payoff cards even if their engine effects are legal. |

## G. Build a deck plan from the opening hand

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 61 | Choose first or second by curve | Compare expected opening plays under each legal turn order and matchup. | A deck reliant on a particular DON!! turn can prefer the opposite order from another deck. |
| 62 | Evaluate the full mulligan | Score legal starting hands by playable turns, searchers, defense and combo access. | Two hands of equal average cost get different keep decisions when only one has a functional opening. |
| 63 | Value searchers by remaining hits | Estimate useful hits using the deck list and known removed cards. | A searcher loses value after its key legal targets are exhausted. |
| 64 | Search for the missing role | Rank revealed cards by the current plan rather than fixed rarity, power or cost. | Select an enabler with payoff already in hand, then reverse when the enabler is present. |
| 65 | Choose discards by opportunity cost | Rank duplicates, unusable costs, Counter value and scheduled future plays. | Preserve a lone +2,000 Counter over an unplayable duplicate in a defensive position. |
| 66 | Exploit bounce as a resource | Score replayable On Play effects and regained hand Counter value against lost board presence. | Returning a spent searcher can beat returning a ready attacker. |
| 67 | Choose which Life card to set | Compare trigger payoff, face-up information, hand Counter loss and deck-out danger. | A CP trigger can outrank a blank card when setting Life, but losing the only defensive card can reverse the choice. |
| 68 | Decide when to replace a Stage | Compare old and new Stage activations, effects on entry and hand Counter value. | Franky keeps the spare Stage when replacement produces no useful payoff. |
| 69 | Track deck-out risk | Include remaining deck size and compulsory draws or mills in terminal evaluation. | A draw engine is avoided when its resolution would lose the game. |
| 70 | Change the deck plan midgame | Reclassify the position after losing an engine, reaching low Life or drawing a finisher. | The same hand changes from setup to closing pressure after the opponent's last blocker leaves. |

## H. Implement ten leader-specific decision packages

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 71 | Water Seven Luffy restand | Compare funding DON!! x3, the second Leader attack and the skipped next Refresh; include an available end-turn ready effect. | The combo is preferred with a second useful swing and skipped when it only strands DON!!. |
| 72 | Franky and Thousand Sunny | Price spare Stages as +3,000 Counters and calculate Sunny's eligible rested target after attacks. | A legal extra attack is found without spending a spare Stage gratuitously. |
| 73 | Spandam CP Life engine | Compare resting the Leader, two DON!! and a CP discard with attacking or using Kaku to prepare Life. | The planner can choose healing at low Life and attacking when the cost leaves it exposed. |
| 74 | Vivi and Rush allocation | Check existing Rush and eligible targets before resting Vivi; reserve a duplicate Koza when it has defensive value. | Vivi can give Rush to a third attacker rather than a Character already able to attack. |
| 75 | Yamato pressure and rested DON!! | Sequence Double Attack and the opposing-Life threshold for the Leader's activated effect. | A first hit that unlocks the effect changes the planned second attack. |
| 76 | Boa Hancock K.O. pressure | Compare DON!! x1 and qualifying Amazon Lily/Kuja bodies against spending that DON!! elsewhere. | Assign the DON!! when a qualifying K.O. matters; skip it with no eligible body. |
| 77 | Sanji Event engine | Compare paying for an Event normally, using the Leader effect, and discarding Events to Osome. | Retain a necessary Counter Event when the draw payoff does not cover next-turn danger. |
| 78 | ST12 Zoro & Sanji sequencing | Require a separate legal bounce payment, a useful restand target and the Leader's attached DON!!. | Character-first yields an extra attack; a one-Character board does not receive that same score. |
| 79 | Nami defensive DON!! | Compare attaching DON!! x1 for the opposing turn with using that resource for current pressure. | With no card to trash, the planned defensive bonus is removed. |
| 80 | Vegapunk Egghead deployment | Compare playing an eligible card with placing it face-up in Life; exclude Leader attacks. | Shaka as a blocker and Lilith as a searcher receive different scores depending on incoming danger. |

## I. Learn from replays without making the LLM the player

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 81 | Mine meaningful disagreements | Replay Astra and OPAI from the same position and group differences by expected outcome. | Two equivalent attacks do not appear as a high-priority tactical error. |
| 82 | Find the first costly divergence | Walk backward from a loss and branch at earlier OPAI choices, stopping at unsupported uncertainty. | The review identifies a decision before the final forced pass and states what is demonstrable. |
| 83 | Mine successful defensive lines | Extract positions where Astra preserved hand or board through several attacks. | At least one fixture distinguishes a useful early Counter from wasteful spending. |
| 84 | Convert explanations into hypotheses | Link each short-term or long-term claim to a replay revision and verify it against card text and board state. | A claimed combo with an unavailable cost is rejected as training guidance. |
| 85 | Learn optional amounts by context | Condition numeric choice estimates on effect, legal values, targets and resources. | The same effect can correctly choose zero in one fixture and a nonzero amount in another. |
| 86 | Learn target ranking by role | Score removal, bounce, restand and discard targets with separate features. | The best removal target is not automatically the best bounce or rest target. |
| 87 | Measure card conservation | Record Counter power spent per saved hit and what playable cards were lost. | A lower Counter count is credited only when survival and board outcome justify it. |
| 88 | Measure pressure conversion | Track attacks that demand defense, attacks against zero Life and the resources spent to create them. | Report per available attack turn so longer games do not automatically appear stronger. |
| 89 | Detect deck-specific regressions | Break every offline result down by leader, opposing leader, seat and opening order. | An aggregate improvement cannot hide a substantial Franky regression in the report. |
| 90 | Preserve deterministic inference | Fit weights offline, version them, use fixed tie-breaking and remove model-service dependencies from OPAI's decision path. | The same recorded position chooses the same move with the network disconnected. |

## J. Ship, observe and verify

| # | Goal | Implementation | Acceptance check |
|---:|---|---|---|
| 91 | Explain the selected line | Record goal ID, immediate objective, future payoff, alternatives considered and uncertainty. | The log identifies a specific funded second attack or explicitly says no future payoff was evaluated. |
| 92 | Keep private information private | Separate player-visible rationale from postgame debug details and filter opponent-only information. | A live spectator cannot infer a hidden card from an opponent's debug explanation. |
| 93 | Resume the same policy after disconnect | Pin snapshot, policy version, metadata version and deterministic search settings. | Resuming before a decision produces the same move and reason. |
| 94 | Retain backward replay compatibility | Store schema versions and replay recorded commands independently of today's candidate order. | A historical game remains replayable after new target combinations are added. |
| 95 | Keep API and MCP decisions equivalent | Route browser, API and MCP OPAI turns through the same policy entry point. | The same snapshot yields equivalent commands across all three routes. |
| 96 | Preserve 2v2 table isolation | Apply the duel planner separately to both Store 2-on-2 tables; scope IDs and legal actions by table. | A blocker, Counter or DON!! from the partner's board cannot pay for a local defense. |
| 97 | Profile worst-case turns | Record node count, branching factor, decision latency and fallback use on search-heavy boards. | Publish p50, p95 and worst observed latency with the search budget and hardware. |
| 98 | Detect policy stalls | Detect repeated equivalent states without resource progress and save the minimal reproducer. | A true optional-effect loop is flagged while a long progressing Franky turn is allowed. |
| 99 | Package a reproducible promotion report | Pin code, card database, policy, goal metadata, fixtures and excluded training games. | Another checkout can reproduce the offline comparison from the report. |
| 100 | Define the return-to-matches gate | Review offline tactical regressions, legality, latency and deck coverage before proposing paired local games; reserve Astra matches for separate authorization. | The report lists remaining weaknesses and distinguishes fixture gains, local win rates and measured Astra results. |

## Evidence and implementation references

- [Improvement plan and diagnosis](OPAI-IMPROVEMENT-PLAN.md)
- [Completed mirror statistics](data/training/random-rematch-10/strategy-analysis.json)
- [Decision generation and OPAI entry point](catalog-game.mjs)
- [Current conditional card goals](opai-card-goals.mjs) and [card profiles](data/opai-card-strategy.json)
- [Attack budget replay audit](data/training/opai-attack-budget-audit.json)
- [Duel and Store 2-on-2 mechanics](RULES-AND-MECHANICS.md)

## Acceptance evidence for Opai20261128v6.0

| Goals | Exercised behavior | Evidence |
|---|---|---|
| 1, 2 | Restore Franky's revision 114, execute all three choices independently, reverse their order and verify the original snapshot byte-for-byte. | [Recorded decision](data/training/opai-franky-decision.json), [tests](test/opai-roadmap.test.mjs) |
| 4, 5 | Separate unlisted, pruned, low-ranked and illegal moves on a placement fixture. Reverse the hidden opposing hand in the Franky fixture and compare the decision trace. | [Branch evaluator](scripts/compare-opai-branches.mjs), [tests](test/opai-roadmap.test.mjs) |
| 7, 10 | Exclude forced actions from fitting and hold out leader matchups together across all revisions, archives and seats. | [Fitting splits](scripts/opai-training-split.mjs), [tests](test/opai-roadmap.test.mjs) |
| 8, 41 | Resolve a 7,000 attack against 5,000 using either equivalent Counter copy. +2,000 takes damage and +3,000 prevents damage. | [Battle tests](test/opai-roadmap.test.mjs) |
| 11, 14, 15 | Generate all six ordinary target pairs, keep the last two eligible Iceburg hits and verify that two legal deck orders produce different draws. | [Pairs](test/opai-planning.test.mjs), [Iceburg](test/catalog-timing.test.mjs), [draws](test/opai-roadmap.test.mjs) |
| 31, 32, 34 | Fund a second attacker, compute each Counter threshold and attack before replacing a ready Character. | [Tactical tests](test/opai-roadmap.test.mjs) |
| 60, 62 | Account for every card in the 37 lists and choose opposite mulligans on equal-cost hands. | [Coverage](data/training/opai-deck-strategy-coverage.json), [tests](test/opai-roadmap.test.mjs) |

These checks cover specific fixtures. Multi-decision search through the opponent's replies remains open. The latency sample covers one recorded decision. The recorded Franky position still produces the historical choice.

The [local comparison](data/training/opai-v6-validation.json) used both seats per seed. To reproduce it, extract the baseline policy from commit 9d460ca. Set OP_SIM_BASELINE_POLICY to that file, OP_SIM_EVAL_POLICY to data/local-action-policy.json and OP_SIM_EVAL_DECKS to all37. Run `node scripts/check-mirror-ranker.mjs 0 1 roadmap6-final`.

## Opai20261128v6.1 verification

- Goals 12 and 13 have assignment tests for overlapping, mandatory and optional target slots. New games generate slot-eligible groups before applying the suggestion cap. Saved games retain their candidate-order version.
- Goals 24, 43, 50 and 69 now have live decision fixtures for immediate deck-out, Nami's alternate win and a zero-Life mixed Counter defense. The Event evaluator covers unconditional battle power boosts. Complex Events, costs and damage-effect wins require additional cases.
- Goals 51–53 have engine-level checks for alternate art, On Play timing, and Koza's conditional Rush and power.
- Goals 65, 66 and 71 have paired tactical examples for hand payments, friendly bounce, and Water Seven restand investment. The Water Seven planner checks the once-per-turn flag, projected attack power, the skipped Refresh, and available end-turn support.
- The [paired comparison against v6.0](data/training/opai-v6.1-validation.json) uses all 37 lists, both seats and split final61. The tests for the new behaviors are in [survival](test/opai-survival.test.mjs), [card goals](test/opai-card-goals.test.mjs), [planning](test/opai-planning.test.mjs) and [roadmap](test/opai-roadmap.test.mjs).

## Opai20261128v6.2 verification

The live battle planner compares up to three ordinary Leader attacks against take-Life, Blocker and plausible symbol Counter replies from the visible board. Each decision is recomputed when the board changes. It can save the last Blocker for a larger ready attacker and preserve symbol Counters when their combined power cannot save a survivable hit. [Planner tests](test/opai-planning.test.mjs) and [defense tests](test/opai-survival.test.mjs) cover goals 25, 28, 36, 44, 45 and 47 within those bounds.

The [archive audit](data/training/opai-archive-battle-audit.json) measures 1,831 Astra choices and 463 resolved battles from 30 historical games. The [local validation report](data/training/opai-v6.2-validation.json) identifies the actual candidate deck, opponent, seat, first player, winner and seed for each of 740 games. These reports supply evidence for goals 81, 87, 89 and 97. Timing is local CPU decision time on archived positions.

New snapshots pin the OPAI policy version, and archived parameter files restore that version's weights and feature flags. The rules engine and card definitions remain shared across versions.

## Opai20261128v6.3 verification

The coin winner now uses both submitted deck lists to compare first and second player resource curves. The pressure planner bounds possible opposing symbol Counters by publicly remaining copies and hand size. Saved new games retain the submitted lists. The [paired validation](data/training/opai-v6.3-validation.json) covers both seats across 37 lists. [Acceptance tests](test/opai-roadmap.test.mjs) cover goals 57 and 61 with identical-situation comparisons for spent Counters, Event affordability and opposite opening curves.

## General OPAI information and Counter goals

Opai20261129v6.4 uses both hand contents, current main-deck orders and Life piles by default. The normal game coordinator remains the final arbiter of every action. Developer batches can disable each information source independently. Astra continues to receive only its acting-seat observation plus the submitted lists. In team games local OPAI reads the two players at its own table.

The general planner looks up reachable combo partners, printed named enablers, Blockers and On K.O. punishments in both lists. It considers taking a survivable Life hit, denying a useful opposing Trigger, searching a known top-deck window and splitting pressure over two Leader attacks. Search and damage forecasts cover explicit card patterns. A complex Counter Event outside the supported subset cancels the exact-hand attack forecast.

Bandai's Counter and Damage steps establish the equality threshold and require payment for each Event. The choice to count individual defensive cards across multiple attacks is informed by senzubeaned's Whitebeard tournament guide. [Bandai comprehensive rules](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf) · [Player strategy guide](https://onepiecetopdecks.com/en-eb1-senzubeaned-how-to-win-with-eb01-whitebeard/)
