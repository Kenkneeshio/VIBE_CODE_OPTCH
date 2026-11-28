# Card interaction and rules-engine plan

Grand Line Table starts with two curated practice decks. The full English catalog is searchable data. Expanding the playable pool requires a reviewed program for each ability and tests of its interactions. The function names below specify the proposed engine interface. The starter implementation can reach this interface incrementally.

The [generated vocabulary inventory](effect-inventory.md) lists every square-bracket marker in the imported effects and Triggers, including exact card names. It also lists brace-delimited types, quoted fragments and candidate operation families. Running the inventory with `--json FILE` produces one audit record per card number, including cards with unmarked prose. A keyword appearing in a card's text might be granted to another card, prohibited or invoked by another effect.

## Sources and versioning

Use the English rules version and effective date associated with the match. The baseline for this plan is version 1.2.1, August 28, 2026. Keep a separate version for the three- and four-seat house rules. Record catalog, reviewed effects, errata revision, format and engine version in the match. Existing games pin their revisions when the catalog refreshes. [Bandai comprehensive rules](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828) · [Official rules and updates](https://en.onepiece-cardgame.com/rules/)

Retain source text and a reviewed override for each affected ability. OP09-058 is a regression fixture. The imported main effect gives its controller a selection of up to one opposing Character. The published correction puts the choice with the opponent and requires one eligible Character when possible. OP05-032's corrected replacement requires resting exactly one eligible other Character. Store the authoritative source URL, date, affected field and approval with each override. Set-specific corrections and question numbers belong in the same review record. [Bandai card list](https://en.onepiece-cardgame.com/cardlist/) · [Card errata](https://en.onepiece-cardgame.com/rules/errata_card/) · [Set-specific correction example](https://en.onepiece-cardgame.com/news/notice_eb05.html) · [Official FAQ](https://en.onepiece-cardgame.com/rules/faq/)

## Identity and names

| Identifier | Meaning in the engine |
| --- | --- |
| `cardNumber` | Canonical printed number such as `OP01-025`. Deck copy limits group on this value, including alternate art. Keep format exceptions explicit. |
| `printingId` | Illustration, language and source image. Switching artwork preserves card rules and deck counts. |
| `physicalId` | One physical copy in a particular game. Used privately for conservation checks and deterministic replay. |
| `objectId` | Rules identity of one appearance of a card in an area. Invalidate old references when a rules-relevant zone change creates a new object. A bounced and replayed Character gets a fresh limit and loses old modifiers. |
| `abilityId` | Stable number and ability ordinal, such as `ST01-001.a1`. Text revisions have separate versions. Each ability can have its own usage limit. |
| `nameId`, `typeId`, `attributeId` | Separate dictionaries built from Bandai values. Keep display text intact including punctuation, articles and accents. Use normalized strings for import lookup and search. |
| `ownerSeat`, `controllerSeat`, `chooserSeat` | Ownership, effect control and authority to choose are independent. Returning a card to its owner and asking an opponent to select a card use different fields. |

Support `nameEquals`, `nameContains`, `sharesNameWith(selected)`, `hasType`, `typeContains`, `hasAllTypes`, `hasAnyType`, `attributeIs` and exclusion predicates. Declare grouping in data so “A and B” is distinguishable from “A or B.” Normalize curly apostrophes and whitespace in import lookup. Resolve ambiguous normalized matches through an explicit dictionary. Fuzzy UI search has no role in rule resolution.

- `OP01-016` filters for the Straw Hat Crew type and excludes the exact name Nami.
- `OP18-001` grants bonuses only to Characters with both Animal and Alabasta.
- `OP16-015` uses a fragment of the Leader name. A quoted fragment in a type clause instead operates on a type.
- `EB04-038` adds both Trafalgar Law and Donquixote Rosinante as names under the rules. Keep such aliases in deck construction and hidden areas. Temporary name changes need their own zone and duration.
- `EB02-039` compares the candidate with the card actually trashed for cost. Save that card's relevant names in the resolution frame.

Card category (Leader, Character, Event, Stage, DON!!), type (such as Alabasta) and attribute (such as Slash) are separate fields. Preserve absence of a printed Counter or effect when a card specifically tests its base information. [Bandai comprehensive rules, sections 2–3](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828) · [Official card lookup](https://en.onepiece-cardgame.com/cardlist/)

## Effect definition and shared functions

Model a reviewed ability as an object with `family` (auto, activate, permanent or replacement), `window`, `validZones`, `conditions`, `usage`, `costs[]`, `steps[]` and `citations[]`. Expressions read the state. Commands request actions. Events record committed changes and their causes. All three use stable identifiers shared by the server, browser, bots and future Android client.

| Proposed function | Contract |
| --- | --- |
| `validateDeck(deck, format, catalogRevision)` | Check quantities, number, color and category, format restrictions, card-specific construction rules, and coverage of every included ability. Report specific failures. |
| `legalActions(state, seat)` | Enumerate playable cards, DON!! attachment, abilities, attacks, responses, pass and end-turn options for this seat's window. Bots and players submit the same action shape. |
| `submitAction(matchId, seat, expectedVersion, actionId, payload)` | Authorize seat, reject stale intent and deduplicate retries, validate against current state and persist the accepted revision. Submit opaque choice handles for hidden objects. |
| `effectiveCard(state, objectId, context)` | Compute current names, type, abilities, cost, power and Counter from base values, permanent effects and duration-limited modifiers. Expose explicit printed/base/current fields. |
| `select(context, query)` | Intersect player scope, area, category, orientation, attribute, name/type, cost/power limits, exclusions and cardinality. Support aggregate constraints such as a combined cost ceiling. |
| `planCost(context, costs)` / `payCost(plan)` | Validate the complete proposed payment, reserve distinct resources, pay in printed order, record the actual objects used and their results. Handle mid-payment impossibility under rule 8-3-1-3-1. |
| `proposeEvent(kind, source, affected, reason)` / `applyReplacements(proposal)` | Give eligible replacements an opportunity before mutation. Record which replacement handled this event, the affected sub-operation and its author. |
| `commitEvent(event)` / `collectTriggers(event)` | Keep the cause, actor, old and new zone, field occurrence and an event group ID. Route immediate rule processing and eligible timed effects to their proper checkpoints. |
| `resolveFrame(frame)` / `answerChoice(choiceId, response)` | Execute ordered steps until a player decision, mandatory processing, end of effect or end of match. Persist the frame and pending player so reloading the screen resumes the same choice. |
| `projectState(state, viewerSeat)` | Provide public counts and field cards, that seat's hand and its currently authorized private look/reveal information. Redact hidden IDs from logs, action lists and bot inputs. |

### Reusable operations

| Family | Functions to implement and inputs to preserve |
| --- | --- |
| Move and play | `moveCards(from, to, position, orientation, reason)`, `playCard(sourceArea, costPolicy)`, `activateEvent(mode)`, `knockOut(target, cause)`. Preserve the semantic event even if two operations have the same destination. Field replacement, paying a cost by trashing and battle K.O. can all end in trash. |
| Deck, hand and order | `draw(n)`, `drawUpTo(n)`, `look(slice, viewer)`, `reveal(selection, audience)`, `reorder(slice, destinations)`, `shuffle(zone, rng)`. A look creates private handles to cards still in their area. Allow top, bottom and split placement in player-chosen order. |
| Life and damage | `dealDamage(source, leader, amount)`, `offerLifeTrigger(card)`, `turnFace(selection, side)`, `moveLife(position, side, destination)`. A card taken from Life by an unrelated effect does not open a damage Trigger window. Track face-up Life and the temporary resolving card when a Trigger is accepted. |
| DON!! and orientation | `rest`, `setActive`, `giveDon(from, receiver, amount)`, `addDon(amount, orientation)`, `returnDon(toDeck, selected)`. Track active cost-area, rested cost-area, attached and reserve. Attached DON!! is neither active nor rested. When its host leaves the field it returns rested to the cost area. |
| Numbers and abilities | `addStat`, `setBaseStat`, `reducePowerToZero`, `grantKeyword`, `suppressAbility`, `grantName`, `grantType`, `setAttribute`. Each modifier carries a source, scope and expiration. A temporary effect that negates abilities leaves the printed base text available to predicates. |
| Payments and permissions | `payPlayCost`, `restDon`, `returnDon`, `trashFromHand`, `restSource`, `moveLifeAsCost`, `payAlternative`; `allow` and `forbid` apply to specific actions, zones and sources. A prohibition takes priority when legal actions are computed. Distinguish a printed Event play cost from an effect's activation cost. |
| Combat | `declareAttack`, `redirectAttack`, `block`, `counterWithCharacter`, `counterWithEvent`, `comparePower`, `finishBattle`. Track the original target, current defender, cause of redirection and a battle ID for expiry. |
| Control flow | `sequence`, `ifCondition`, `ifPaidOrPerformed`, `chooseMode`, `optional`, `forEach`, `repeat`, `doSimultaneously`, `schedule`. Store outputs under named bindings so later clauses can inspect the selected, played or trashed card. |
| Game rules | `modifyDeckRule`, `replaceResult`, `declareWin`, `grantExtraTurn`, `skipOrRestrictAction`, `count`, `sum`, `compare`. Exceptional effects such as OP03-040 winning at deck-out and OP05-119 granting a turn use explicit reviewed hooks. |

Keep cost components, conditions and instructions distinct. A circled number pays active DON!!, a DON!! minus cost returns selected DON!! from the eligible field areas, and a DON!! multiplier usually checks the attached count. The generated inventory classifies the multiplier as a condition. Examine its timing when compiling a complete ability. [Bandai comprehensive rules, sections 8 and 10](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828)

### Example programs

| Card | Reviewed behavior to encode | Cases that a text match misses |
| --- | --- | --- |
| ST01-001 Monkey.D.Luffy | Main activation outside battle, once per turn per Leader. Give up to one rested DON!! to self or a friendly Character. | Paying a normal cost can supply the rested DON!!. Permit zero when resolving an optional quantity. Do not move an active DON!! through this effect. |
| OP01-001 Roronoa Zoro | Permanent while it is this controller's turn and the Leader has at least one attached DON!!. Add 1,000 power to every friendly Character. | Two attached DON!! still yield one aura. Include newly played Characters and remove the aura when its condition ceases. The Leader receives its own attached-DON!! bonus separately. |
| OP01-016 Nami | On play, privately look at the top five, select zero or one eligible card, reveal it, add to hand, let the owner order the leftovers at the bottom. | Fewer than five cards, a zero selection and a selected card with another artwork must all work. No public leak of the unselected cards. |
| OP05-032 Pica | Intercept a proposed K.O. once per turn, optionally resting exactly one other eligible Character as the replacement. | Decline, no payable target, multiple replacements, and a later K.O. after use. Apply the published correction. |
| OP01-121 Yamato | Register its inherent alternate name. Apply Double Attack to Life damage and Banish to the disposition of cards taken by that damage. | One hit is still one attack. Test against 0, 1 and 2 Life and preserve the distinction between losing from a hit at zero and taking the last Life card. |
| OP18-001 Karoo | Use `hasAllTypes` in a permanent grant of Rush and power. A separate once-per-turn ability watches friendly Alabasta Character K.O. events and draws. | Removing a Character for field capacity creates no K.O. event. A dual-type card qualifies for both abilities at the appropriate times. |

## Windows, choices and priority

1. Setup orders the seats, shuffles, deals opening hands, offers the redraw, then places Life. Track first-turn privileges per seat. Turns progress through refresh, draw, DON!!, main and end. Represent phase-start and phase-end timings separately from modifier expiry. [Official play guide](https://en.onepiece-cardgame.com/rules/)
2. An attack identifies its attacker and defender, then opens attack effects, block, counter, damage and battle-end processing in order. Recheck that both battle objects remain in their areas after attack, block and counter. Only the defending seat may block once. It may perform multiple legal counter actions. Equal final power favors the attacker.
3. A choice has an authorized seat, allowed visible handles, minimum, maximum, destination and ordering constraints. Choose when the instruction is reached. “Up to” allows zero. A mandatory public choice selects as many as possible. A qualifying hidden card has special search-failure rules. A draw-up-to decision may stop after each draw.
4. Each resolution frame records its step and previous outcomes. A “then” step can still run after an impossible prior instruction. Scope an “if” gate over exactly the text it controls. Keep “if you do” dependent on actual payment or action. Prompt again only when a genuinely new choice arises.
5. Record simultaneous automatic effects in a timing group. The turn player orders their eligible effects in the group, then the other side orders theirs. Preserve previously pending effects before newly eligible effects in the cases in rule 8-6. Handle nested abilities after the enclosing ability completes. Damage processing has a specific Life Trigger interruption and defers ordinary pending effects until its sequence completes.
6. Use explicit pre-event replacement ordering, including the originating card's precedence. Offer eligible choices, track applications by event and prevent a replacement from recurring on that same process. Continue any remaining steps after the replaced step. Resolve an On K.O. using its eligible field state and its special transition to trash.
7. Recompute valid permanent effects and durations at checkpoints. Preserve player-chosen order and repeat until stable where rule 8-1-3-3-5 applies. Competing base-power or base-cost setters use the highest applicable setter. Keep signed costs inside calculations and clamp the exposed cost. Use a distinct numerical policy for power. Add explicit expiry points for this battle, this turn, end phase and a specified seat's next turn.
8. Evaluate deck-out, defeat and outcome replacements as rule processing, including during other operations. A pending choice must be cancelled if the match ends. For a repeated mandatory loop or a player-stoppable loop, implement the choices and results in rule 11-1. Persist a diagnostic trace when replay finds an unclassified cycle.

The detailed timing references for these cases are sections 1, 3, 4, 6–11 of the official rules. Track card-specific exceptions with the applicable published Q&A. [Comprehensive rules](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828) · [Official FAQ](https://en.onepiece-cardgame.com/rules/faq/)

## Three- and four-seat house rules

The published comprehensive rules cover two seats. Version the following policy for expanded effects before making such cards available to a three- or four-seat table. [Bandai comprehensive rules, section 1-1](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828)

| Printed reference or event | Proposed binding |
| --- | --- |
| “Your” / “owner” | Bind to effect controller / physical owner respectively. |
| Attack or defense | Attacker chooses one living opposing seat and a legal target there. Only that defender may block or counter. |
| “Your opponent” in battle | Bind to the opposing combatant for the resolving combatant's effect. A third seat's optional observer effect requires an explicit reviewed multiplayer binding. |
| “Your opponent” outside battle | Choose one living opponent for this ability at its first required reference. Preserve the binding for all dependent clauses, comparisons, return payments and delayed effects. |
| “All of your opponent's Characters” | Apply to the bound opponent's field. A rules definition that affects all opposing seats must request the separate `allOpponents` scope. |
| “Opponent's turn” and attack reactions | A noncontroller turn satisfies the turn condition. The starter house policy limits attack reactions to combatants. Table-wide attack listeners require an explicit reviewed opt-in. |
| Simultaneous choices and ordering | Use active seat followed by the remaining surviving seats clockwise. Each seat chooses the order of its own eligible abilities. Freeze seat order for the timing group. |
| Elimination | Skip the seat in turn order. Remove its board and invalidate pending handles and passive grants tied to it. Keep ownership in history. Resolve surviving legal parts of effects. Choose a replacement target only if the reviewed ability explicitly permits it. |
| Duration, extra turns, outcomes | Bind “your opponent's next turn” to a seat and an exact boundary. Define expiry on elimination, insert a granted turn after the current one, and determine the final survivor only after simultaneous defeat processing. A tied final elimination needs a declared draw policy. |

Keep separate coverage flags for duel and multiplayer. A card with an unresolved opponent binding stays available for browsing while its multiplayer rules are reviewed.

## Implementation sequence and acceptance

| Stage | Deliverable | Conditions to promote cards |
| --- | --- | --- |
| Practice | Curated ST01-001 and OP01-001 decks, simple Rush/Blocker cards, numeric counters, resource flow and combat. | Source/art validated, all included printed abilities accounted for, gameplay exercised at two to four seats. Consult the repository test suite for the implemented subset. |
| Reviewed abilities | Typed selectors, identity dictionary, ability IDs, resource operations and coverage registry. Port the two leader effects to these structures first. | Existing gameplay tests still pass. One conformance fixture per ability, including a negative case. Fixtures check zone, power and resource conservation. |
| Windows and hidden zones | Trigger offers, Events, Stages, origin zones, resumable choices, ordered slices, delayed/automatic timings. | Test a counter Event, search/reorder, face-up Life, and resume both sides of each prompt. Assert that another viewer cannot reconstruct unselected cards. |
| Complex interactions | Replacements, granted abilities, change-of-zone identity, simultaneous effects, duration dependencies, documented exceptions and corrected card text. | Pairwise fixtures where operations meet. Include Double Attack with Banish, Blocker with Unblockable, conditional Rush with loss of its source, negation with a granted effect, and Multi-K.O. with once-per-turn draws. |
| Set rollout | Review card programs by set and measured family coverage. Enable cards by format and seat count. | Replays pin seed and versions. Include errata conflicts, exact versus partial names, four-seat target elimination, bot/player action parity and unsupported-program rejection. |

For each new import, regenerate the inventory, diff text hashes, review unknown markers and unmarked prose, map ability clauses to existing operations, then add a narrow primitive or card-specific exception only if its semantics require one. Track each card and ability through `catalogOnly`, `draft`, `duelVerified` and `multiplayerVerified`. A refresh changes coverage only after its affected fixtures pass.
