# Grand Line Table

A browser-based One Piece Card Game practice table for one human and one to three AI opponents. Choose ST01-001 Monkey.D.Luffy or OP01-001 Roronoa Zoro, play as a guest, or create an email/password account to resume your match across browser sessions on the same server.

## Rules, cards and assets

| File | Contents |
| --- | --- |
| [Rules and mechanics](RULES-AND-MECHANICS.md) | Single reference for play, effect timing, keyword interactions and the project's multiplayer house rules. Includes direct links to Bandai's full manuals and rulings. |
| [Master card list](data/cards.json) | One JSON object keyed by card number. Includes effects, Triggers, costs, power, counter, Life, names, types, attributes, colors, rarity, block and printing/product records. An empty printed-stat field means that the card has no printed value for that stat. |
| [Game art, UI and effects ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/deck-workshop-v0.2.0/game-ui-effects.zip) | Compass artwork, interface markup, browser interactions, styles and motion effects. |
| [Card art ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/assets-2026-11-27/card-art.zip) | OPPP print-sheet fronts under `public/art/<card number>.webp` for the inspector and table. |
| [Card thumbnails ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/assets-2026-11-27/card-thumbnails.zip) | Small previews under `public/thumbnails/<card number>.webp` for the library grid. |

The image packs use one artwork per rules card number. Alternate printing IDs and product names are indexed in the JSON. To install either card pack, extract its `public/` directory into the checkout. Each ZIP has its own `manifest.json` with file hashes and inventory. Browse the [asset release](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/tag/assets-2026-11-27) for counts and download sizes.

## First launch

Install Node.js 24 or later. The server uses Node's built-in SQLite support and has no npm dependencies.

```sh
git clone https://github.com/Kenkneeshio/VIBE_CODE_OPTCH.git
cd VIBE_CODE_OPTCH
npm start
```

Open [Grand Line Table on this computer](http://127.0.0.1:4197). The checkout includes the searchable English card catalog and deck lists. A fresh clone loads card thumbnails from OPPP over the internet. To cache higher-resolution fronts for the playable decks, use the importer below.

## Playing

Open **My decks** to generate a 50-card list for a Leader, paste an existing OPPP list, or add cards by name and printing. An account can save multiple named decks and edit them later. Choose **Use for match** on a practice-ready deck to bring that exact list into a match against the built-in AI decks. Other catalog decks and unfinished drafts can be saved and exported for printing. General generation matches the Leader’s colors and a cost curve. Tournament restrictions and special construction effects require separate review.

**Copy for OPPP** and **Download .txt** keep line order, quantities and exact art codes, including mixed copies such as `2xOP01-025` and `2xOP01-025AA1`. The picker offers the alternate arts listed by OPPP, DON!! designs and print backs. Numbered alternates use OPPP’s own labels. The browser loads alternate previews from OPPP. Refresh the print-label snapshot with `python scripts/sync_print_codes.py`. [OPPP Print](https://oppp.online/print)

- Choose a captain, select two to four seats and start a match. Each deck has one Leader, 50 main-deck cards and ten available DON!!.
- Keep your opening hand or redraw once. Select a card in hand to inspect it and pay its cost. Select a friendly card to attach DON!! or declare an attack. Defenders can use active Blockers and discard character counters.
- Luffy can assign a rested DON!! once per turn. Zoro with an attached DON!! gives all friendly Characters +1000 power during his turn. The curated decks also support unconditional Rush and Blocker.
- Three and four seats use a free-for-all house format. A captain can attack any surviving opposing seat. Only that defender responds to the attack. Eliminated seats are skipped. The last survivor wins.
- Open **Card library** to search the full catalog by name, number, color, and card kind. The current playable decks contain 21 distinct card numbers. Broader effect support follows the [rules-engine plan](docs/rules-engine.md).

## Card data and artwork

The snapshot contains 2,969 distinct English card numbers from 62 Bandai series. Alternate printings share one rules record per printed number. Each record contains its printed name, category, cost or Life, power, counter, color, types, attribute, block, effect and Trigger. The inventory preserves reference punctuation for rules review. [Bandai card list](https://en.onepiece-cardgame.com/cardlist/) · [Catalog source record](data/catalog-source.json)

Card fronts come from printable OPPP sheets. The library loads local thumbnails when installed and otherwise requests OPPP previews. The inspector opens the full local front when installed. [OPPP print](https://oppp.online/print) · [Practice deck artwork source record](data/art-source.json)

With Python 3.10 or later:

```sh
python -m pip install -r requirements-import.txt
python scripts/sync_cards.py --art-only
```

To update the catalog, reuse existing deck art and regenerate the vocabulary inventory:

```sh
python scripts/sync_cards.py
python scripts/effect_inventory.py
```

Restart the server after updating the catalog. Review catalog and inventory changes before enabling new cards. Use `--refresh-art` to replace cached printable images.

To rebuild the release assets, run `python scripts/build_card_fronts.py` and then `python scripts/package_art.py`. The first command caches print fronts and checks multi-card sheets against numbered OPPP previews. The second derives thumbnails, packages the browser assets and verifies image dimensions and SHA-256 hashes. The ZIPs are written to `assets/`.

## Rules, functions and effect coverage

- [Rules-engine plan](docs/rules-engine.md) covers card and printing identity, aliases and traits, selectors, costs, targets, timing, choices, modifiers, replacements, battle, hidden information, errata, multiplayer seat binding, and promotion tests for playable abilities.
- [Effect inventory](docs/effect-inventory.md) maps every distinct bracketed term to its role and lists type references, quoted fragments, candidate operation families and example card numbers. To export the per-card audit, run `python scripts/effect_inventory.py --json inventory.json`.
- [Practice engine](engine.mjs) validates moves and resolves the two curated decks. Bots submit moves through the same action processor. Clients receive counts for hidden zones and their own hand.

## Accounts, saves and Android

The Node server stores accounts, hashed opaque sessions and matches in `runtime/table.sqlite`. Passwords use salted scrypt. Each account keeps one match, saved after each accepted move. Signing into an empty account carries over the guest's match. Signing into an account with an existing match restores that account's table. Email is the sign-in identifier. Inbox verification, password recovery and human multiplayer are future work.

The HTML/CSS/JavaScript client works at phone widths. The rules and database run on the server. A future Android WebView or native client can use the same JSON API. Relevant routes are `GET /api/setup`, `GET /api/state`, `GET /api/cards`, and `POST /api/{new,move,register,login,logout}`. New matches and moves include the last observed revision for stale-request detection. Account identity uses a same-origin HttpOnly session cookie.

For another deployment, configure `HOST`, `PORT`, and `GAME_DATA_DIR`. Use HTTPS and set `COOKIE_SECURE=1` behind an HTTPS reverse proxy. The default host is loopback. Keep the runtime directory on persistent storage.

## Verification

```sh
npm test
python scripts/effect_inventory.py --check
```

The suite covers deck legality within the practice pool, card conservation, hidden hands, combat, leader abilities, complete matches with two to four seats, account persistence and stale actions.

Grand Line Table is an unofficial fan project. One Piece and the One Piece Card Game belong to their respective rights holders.
