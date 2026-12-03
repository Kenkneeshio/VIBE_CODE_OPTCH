# How to play OP Sim Game

[1v1 duel](#duel) · [2v2 Buddy Battle](#team) · [Store 2-on-2](#store) · [Official references](#sources)

<a id="duel"></a>

## 1v1 duel

Win by dealing damage to the opposing Leader when they already have zero Life. An empty main deck also loses the duel unless a card changes the result. Taking the last Life card leaves the defender in the game. [Bandai comprehensive rules, section 9](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828)

Pick two decks and deal. Choose **Play first seat against AI** to control Player 1, **AI step** for a single decision, or **Watch AI play** for both seats. Each prompt names the seat whose decision is due. Select a card or action, then confirm its targets when prompted. The table saves after every accepted decision. [Open a 1v1 duel](/catalog-table.html?format=1v1)

## Before the first turn

Choose one Leader. Build a 50-card deck of eligible Characters, Events and Stages in the Leader’s colors, normally with at most four of a card number across its different illustrations. Supply ten DON!! separately. Determine who goes first, draw five each, then offer each player one whole-hand redraw, starting with the first player. After redraws, deal face-down Life according to each Leader’s Life value. [Manual, printed pages 6–7](https://en.onepiece-cardgame.com/pdf/rule_manual.pdf?20230623#page=8)

In the interactive simulator, the opening method defaults to a coin flip. You can select **Rock, paper, scissors** before dealing a duel or Buddy Battle. After the ready countdown, both captains lock one throw each. The table reveals both hands together and repeats ties. The winner chooses which side plays first, followed by the normal mulligans. Store 2-on-2 uses a separate coin flip at each table.

Your field has a Leader area, space for five Characters, one Stage slot and a cost area for DON!!. Your hand, deck, Life and trash serve different purposes. Effects identify both the starting area and the destination. For example, returning a Character to hand, placing it at the bottom of the deck, and knocking it out produce three different outcomes. [Manual, printed page 5](https://en.onepiece-cardgame.com/pdf/rule_manual.pdf?20230623#page=7)

## Taking a turn

| Phase | What to do |
| --- | --- |
| Refresh | Recover attached DON!! to your cost area and ready your rested cards. |
| Draw | Draw one. The starting player skips this draw on their first turn. |
| DON!! | Add two active DON!! from your DON!! deck, or as many as remain. The starting player adds one on their first turn. |
| Main | Play cards, use eligible abilities, attach active DON!! and declare legal attacks in the order you choose. Both players have a first-turn attack restriction. |
| End | Resolve end-of-turn abilities and expire modifiers at their specified boundaries before passing the turn. |

Rest active DON!! to pay a play cost. Attaching a DON!! to a friendly Leader or Character grants 1000 power during your turn. For example, a 5000-power Leader with one attached DON!! attacks for 6000. Its ordinary defending power on the next player’s turn is 5000. An effect can change either number. [Play guide](https://en.onepiece-cardgame.com/play-guide/) · [General Q&A](https://en.onepiece-cardgame.com/pdf/qa_rules.pdf?20250228)

## Resolving an attack

1. Rest an eligible attacker and choose the opposing Leader or a rested opposing Character. A newly played Character normally waits until a later turn to attack. Resolve abilities whose timing is the attack declaration.
2. The defender can use an eligible active **Blocker** to intercept. The blocker becomes the battle target.
3. The defender may use Character counters from hand and eligible Counter Events. Pay Event costs and resolve each effect. Character counter power lasts for this battle.
4. Compare final power. Equal power favors the attacker. A defeated defending Character is K.O.’d. A successful attack against a Leader normally deals one damage.
5. End battle and expire battle-only modifiers. Resume the main phase if the game continues.

For example, at 6000 against 5000, a +1000 counter leaves a tie, so the attack still succeeds. A total +2000 counter raises the defender to 7000 and stops it. [Manual, printed pages 11–13](https://en.onepiece-cardgame.com/pdf/rule_manual.pdf?20230623#page=13) · [Play guide](https://en.onepiece-cardgame.com/play-guide/)

Damage normally moves a Life card to hand. A player who loses their last Life card can keep playing. Damage to their Leader while already at zero Life meets a defeat condition. An empty main deck is another defeat condition. Follow applicable card-specific rules and immediate defeat processing. [Comprehensive Rules §§1, 4, 7, 9](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828)

## Reading effects

The catalog table identifies the first player, the turn player and the player who must make the next decision. During an attack, the turn stays with the attacker while the defender chooses whether to block or counter. Turn numbers on new log entries count individual player turns. Automatic phases appear in the move log. The field shows current power and cost, attached DON!!, active or rested state, effective combat keywords, and used once-per-turn abilities. [Open the table](/catalog-table.html)

Open a card in the library to see its Buddy Battle availability and how each printed clause maps to the 1v1 engine. “Matched by keyword or timing” identifies a candidate instruction. A manually reviewed link applies to the fingerprinted versions of the printed text and engine program. A confirmed discrepancy places the card on hold for new catalog matches and training. An affected saved match can be inspected or conceded. The per-card data includes source text, normalized markers, timing, costs, targets and conditions where the engine defines them. The shared-field Buddy engine checks its own supported pool at deck submission. Official tournament eligibility depends on the event, date and card pool. [Card library](/#library) · [Download all clause mappings](/card-effect-audit.json.gz) · [Bandai restrictions](https://en.onepiece-cardgame.com/news/restriction.html)

### Checking the simulator before training

| Check | What it exercises | Run from the project directory |
| --- | --- | --- |
| Card inventory | Every local identity, printed effect, Life Trigger and compiled definition against the downloadable audit | `python scripts/effect_evidence.py --check public/card-effect-audit.json.gz` |
| Card execution | Setup, playing cards, Counter Events and Life Trigger decisions in controlled positions | `node scripts/check-catalog-cards.mjs --all` |
| Semantic regressions | Expected outcomes from specific board positions, direct illegal commands, timing, information visibility and save recovery | `npm test` |
| Leader smoke test | A complete seeded duel per catalog Leader | `node scripts/check-catalog-leaders.mjs --all` |
| Deck and team simulations | Every pair of the 37 curated and archived lists with first player swapped, plus the Buddy presets and Store team fixtures | `node scripts/check-catalog-matches.mjs --archive` and `npm run test:teams` |

New catalog and Buddy recordings identify the rules version for each decision. Historical recordings may offer a different legal menu after a correction. Keep their original actions and verify replay legality before using them as training examples. A completed simulation tests the path those players took. A card-specific regression tests the chooser, costs, targets, timing and result in its stated position.

The December 3, 2026 audit covers **2,970 local card numbers**, including 2,675 with printed text and 295 with no printed ability or Life Trigger. It accounts for **5,023 clauses** and **3,947 engine instructions**. Reviewers checked 261 clause links manually. The remaining links come from the printed wording, timing, keywords and operation matching. For a worked ruling, open Edward.Newgate (OP08-043) in the library. Its regression checks which Characters were present, attack legality before payment, the two discards, subsequent triggers and expiry. Shared-field Buddy Battle supports 348 card numbers including its four Leaders. [Card library](/#library) · [Bandai OP08 Q&A](https://en.onepiece-cardgame.com/pdf/qa_op08.pdf) · [Bandai OP11 Q&A](https://en.onepiece-cardgame.com/pdf/qa_op11.pdf)

| Printed term | Decision at the table |
| --- | --- |
| Rush / Rush: Character | The newly played Character can attack this turn. The qualified form permits only a Character as its target that turn. Normal target legality and the first-turn restriction still apply. |
| Blocker / Unblockable | Blocker lets a defender redirect an attack by resting the intercepting card. Unblockable prevents use of Blocker against that attack. |
| Double Attack / Banish | Double Attack changes Life damage to two. Banish trashes Life taken by that attack and prevents its Trigger. Double Attack is one attack, with one counter step. |
| Trigger | On taking damage, the defender can reveal an eligible Life card and resolve its Trigger in place of taking it into hand. Moving a Life card for an unrelated cost does not open this choice. |
| Main / Activate: Main / Counter | Check whether you are activating an Event from hand, a main-phase ability, or an Event in the defensive counter step. A Character’s printed counter number is another way to defend. |
| On Play / When Attacking / On Your Opponent’s Attack / On Block / On K.O. | Match the named event. Paying a cost by trashing a Character, or making room on a full field, does not cause a K.O. |
| Your Turn / Opponent’s Turn / End of Your Turn / End of Your Opponent’s Turn | A turn qualifier restricts when text applies. An end-of-turn label identifies an activation timing. |
| Once Per Turn / DON!! ×N / DON!! −N | Track uses per ability and card instance. Check attached DON!! for the multiplier. For a minus cost, return the required DON!! to the DON!! deck from eligible field areas. |

For the exact keyword definitions and card-specific exceptions, consult [Comprehensive Rules §10](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828#page=24), the [general Q&A](https://en.onepiece-cardgame.com/pdf/qa_rules.pdf?20250228), and the [set FAQs](https://en.onepiece-cardgame.com/rules/faq/).

### When several cards interact

- **Identify the source and the chooser.** A printed card number identifies a rules card across alternate arts. A name, type, attribute and color are different selection criteria. A card can acquire another name or type through its text. For example, the corrected OP09-058 makes the opponent choose their eligible Character. [Card errata](https://en.onepiece-cardgame.com/rules/errata_card/) · [Card list](https://en.onepiece-cardgame.com/cardlist/)
- **Read the payment and the instruction separately.** Identify activation conditions, pay required costs, then follow the instructions in order. A choice of “up to” allows zero. Check which later step depends on an earlier payment or result. [General Q&A](https://en.onepiece-cardgame.com/pdf/qa_rules.pdf?20250228)
- **Identify the effect family.** An activated ability needs a legal activation window. An automatic ability waits for its event. A permanent ability can continuously affect the board while its conditions hold. A replacement changes an event before it happens. An effect can also set a duration or arrange an action for later. [Comprehensive Rules §8](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828)
- **Preserve timing and information.** When both players’ effects become eligible together, start with the turn player. Newly eligible effects can wait behind already-pending ones. Life Triggers have special damage timing. A private look at deck cards and a public reveal give different players different information. [Comprehensive Rules §§8.6 and 11](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828) · [Set rulings](https://en.onepiece-cardgame.com/rules/faq/)

<a id="team"></a>

## 2v2 Buddy Battle

Four players play one match. A1 and A2 are partners, as are B1 and B2. In the lobby, choose a Buddy preset for each seat and accept ready. A1 and B1 represent their teams for the opening method. The winner chooses first or second. Each player gets a five-card hand and one mulligan. Each Leader starts two Life below its printed value. [Open Buddy Battle](/catalog-table.html?format=2v2)

**Turns.** If A starts, seats act A1, B1, A2, B2 in order. If B starts, reverse the team letters. The first seat on each team skips its first draw and receives one DON!!. The remaining seats draw and receive two. Everyone waits until their own second turn to attack.

**Attacks and defense.** Attack an eligible target on either opposing field. Both defenders can respond. Pass priority to let your partner block or counter. One Blocker redirects the attack. Counter Events use the paying player's DON!!. Each player controls their own attackers, hand and DON!!. Partners may inspect each other's hands. Okiku can attack one opponent and rest a Character belonging to the other. [Bandai Buddy Battle rules](https://en.onepiece-cardgame.com/pdf/rule_buddy_event.pdf) · [Official Q&A](https://en.onepiece-cardgame.com/pdf/qa_buddy_event.pdf?20230602=)

**Victory.** Both teammates stay in the game at zero personal Life. Damage to either Leader when the defending pair are already both at zero wins the match. A team also loses if both main decks are empty. Conceding ends the team match.

**Playable decks.** The four starter lists use Roger, Franky, Zoro and Luffy. Custom lists can use these Leaders with supported Characters and effects. The server identifies unsupported cards before dealing. The Buddy bot uses the active seat's legal actions. The Roger neural opponent is trained for 1v1. [Buddy deck lists](/buddy-decks.json)

<a id="store"></a>

## Store 2-on-2

Choose four decks. Player A1 faces B1 at Table 1, while A2 faces B2 at Table 2. Both tables use the 1v1 rules above, including normal starting Life and the first-turn attack restriction. The simulator initializes both duels together, chooses the first seat separately at each table using the match seed, and displays one decision at a time. Each table keeps its own turns, targets, hands and DON!!. A Blocker or Counter defends only its own table. [Bandai Store 2-on-2 Battle](https://en.onepiece-cardgame.com/events/2025/store_2on2/)

### Choose partners

Teammates must have different Leader color combinations. For example, Karoo (red/blue) can team with Franky (green/purple). Karoo and Vivi (red/blue) cannot team up, even though they are different Leaders. The usual four-copy limit applies per player, counting alternate printings together. Printed deck-building exceptions still apply. Opposing teams may use the same Leader. [Team deck regulations](https://en.onepiece-cardgame.com/pdf/rule_2on2.pdf?20250131#page=2)

### Score the round

| Round | Table 1 win | Table 2 win |
| --- | --- | --- |
| Odd, including round 1 | 3 points | 2 points |
| Even, including round 2 | 2 points | 3 points |

A loss earns zero. For example, if A1 wins Table 1 and B2 wins Table 2 in round 1, Team A wins **3–2**. Winning both tables earns **5–0**. Conceding awards that duel to the opponent. Finish both duels to settle the round. At a multi-round event, organizers accumulate those points and apply tournament tiebreakers. The simulator reports the selected round. [Bandai scoring and priority rules](https://en.onepiece-cardgame.com/pdf/rule_2on2.pdf?20250131)

### Play at the team table

Select **2v2 · Store 2-on-2 (two tables)**, choose the round number and four decks, then **Deal match**. The scoreboard shows the priority table and each result. Choose **Play first seat against AI** to play A1 while the simulator handles B1, A2 and B2. Choose **Control every decision** to direct both tables yourself. **Watch AI play** runs the whole round. Reload to resume. [Open Store 2-on-2](/catalog-table.html?format=store)

Earlier Store 2-on-2 saves resume under their original rules.

<a id="sources"></a>

## Official references

| Official source | When to open it |
| --- | --- |
| [Official Rule Manual v1.11 (PDF)](https://en.onepiece-cardgame.com/pdf/rule_manual.pdf?20230623) | Setting up your first game, paying costs and following an illustrated battle. |
| [Comprehensive Rules v1.2.1 (PDF)](https://en.onepiece-cardgame.com/pdf/rule_comprehensive.pdf?20260828) | Resolving precise timing, replacement effects, hidden information and keyword interactions. |
| [Interactive play guide](https://en.onepiece-cardgame.com/play-guide/) | Walking through turns and attacks. |
| [General rules Q&A (PDF)](https://en.onepiece-cardgame.com/pdf/qa_rules.pdf?20250228) and [card-set FAQs](https://en.onepiece-cardgame.com/rules/faq/) | Checking how a particular interaction plays out. Search by printed card number. |
| [Card list](https://en.onepiece-cardgame.com/cardlist/), [errata](https://en.onepiece-cardgame.com/rules/errata_card/) and [official updates](https://en.onepiece-cardgame.com/rules/) | Finding card text, subsequent corrections and set-specific notices. Corrected wording applies to earlier printings. |
| [Format restrictions](https://en.onepiece-cardgame.com/news/restriction.html) | Checking eligibility in a given format on the date of play. |
