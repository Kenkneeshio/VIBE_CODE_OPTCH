# Local AI analysis of the 30 Astra mirrors

Astra 6.2 Low won all 30 recorded games. Every recorded decision was replayed. For all 1,831 non-forced Astra choices, both local policies independently played from the same pre-move position. The replay then continued with the recorded move. These agreement counts describe training examples. Competitive validation used separate game seeds.

| Astra choice | Positions | Previous exact choice | Updated exact choice |
|---|---:|---:|---:|
| PLAYER_CHOICE | 329 | 215 | 215 |
| PLAY_CARD | 181 | 84 | 70 |
| ARRANGE_TOP_CARDS | 80 | 37 | 37 |
| ACTIVATE_EFFECT | 122 | 32 | 32 |
| SELECT_TARGET | 304 | 143 | 143 |
| ADVANCE_PHASE | 73 | 0 | 35 |
| PASS | 210 | 147 | 153 |
| ATTACH_DON | 166 | 12 | 42 |
| DECLARE_ATTACK | 286 | 71 | 137 |
| DECLARE_BLOCKER | 15 | 9 | 9 |
| USE_COUNTER | 46 | 16 | 28 |
| REVEAL_TRIGGER | 15 | 13 | 13 |
| USE_COUNTER_EVENT | 4 | 2 | 1 |
| **All choices** | **1831** | **781** | **915** |

## Where the losses developed

Astra had more Characters on the field for 25 of its 30 finishing attacks. It aimed 242 of its 286 attacks at the Leader. Across the same 30 matches, the original local seats declared 177 attacks and spent 210 Character Counters. Astra declared 286 attacks and spent 46 Character Counters. The players had different boards, so these totals alone do not establish a mistake. On the identical 286 attack positions, the previous production bot attacked 102 times. The updated bot attacks 242 times.

When the opponent had zero Life, a branch search tried each legal attack on that Leader from every recorded local decision. None produced an immediate local win with only mandatory passes remaining. That test covers single attacks with forced passes. Multi-attack winning lines and choices with multiple legal defensive replies remain open.

## What changed

The bot can attack before playing over a Character, attach DON!! to bring a ready attacker into range, pass when already safe, or combine Character Counters when a single one cannot defend. A four-action classifier chooses among attacking, playing a card, attaching DON!! and ending the turn. It uses visible information about available DON!!, attackers, board space and hands. On the 684 applicable Astra positions it predicted 447 action types correctly when the whole game being scored was excluded from fitting. Low-confidence predictions defer to the tactical policy.

## Independent games

The tactical rules alone went 326–274 against the previous production AI across three confirmation splits. Adding the learned main-phase choices went 122–78 against the tactical version in development. The frozen combined update then went 125–75, 125–75 and 134–66 on three new splits against the previous production policy. Each includes same-deck and different-deck games with paired seeds and controller seat swaps. All 600 games finished.

A separate 200-game test used only identical deck lists on both sides, with ten seeds per list and both seat assignments.

| Mirror deck | Updated wins | Previous wins |
|---|---:|---:|
| Sakazuki | 16 | 4 |
| Saint Gunko | 16 | 4 |
| Franky | 15 | 5 |
| Imu | 13 | 7 |
| Donquixote Doflamingo | 13 | 7 |
| Edward.Newgate | 13 | 7 |
| Rob Lucci | 12 | 8 |
| Monkey.D.Luffy | 11 | 9 |
| Spandam | 11 | 9 |
| Roronoa Zoro | 11 | 9 |

The updated AI won 131 of 200 mirror games. Twenty games per deck are enough to flag weak matchups for inspection, but individual rates are noisy. Card plays, activated effects, optional target selection and DON!! placement still differ substantially from Astra. There was no new Astra match in this evaluation.
