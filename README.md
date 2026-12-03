# Grand Line Table

A browser-based One Piece Card Game simulator for 1v1 duels and 2v2 team rounds. Play with AI, control every decision, or watch the bots. Sign in by email to save decks and resume matches.

## Rules, cards and assets

| File | Contents |
| --- | --- |
| [Rules and mechanics](RULES-AND-MECHANICS.md) | Player manuals for 1v1 and 2v2, including setup, battles, effects, team scoring and Bandai references. The game serves this file at `/formats.html`. |
| [Master card list](data/cards.json) | One JSON object keyed by card number. Includes effects, Triggers, costs, power, counter, Life, names, types, attributes, colors, rarity, block and printing/product records. An empty printed-stat field means that the card has no printed value for that stat. |
| [Game art, UI and effects ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/deck-workshop-v0.2.0/game-ui-effects.zip) | Compass artwork, interface markup, browser interactions, styles and motion effects. |
| [Card art ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/assets-2026-11-27/card-art.zip) | OPPP print-sheet fronts under `public/art/<card number>.webp` for the inspector and table. |
| [Card thumbnails ZIP](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/download/assets-2026-11-27/card-thumbnails.zip) | Small previews under `public/thumbnails/<card number>.webp` for the library grid. |

The image packs use one artwork per rules card number. Alternate printing IDs and product names are indexed in the JSON. To install either card pack, extract its `public/` directory into the checkout. Each ZIP has its own `manifest.json` with file hashes and inventory. Browse the [asset release](https://github.com/Kenkneeshio/VIBE_CODE_OPTCH/releases/tag/assets-2026-11-27) for counts and download sizes.

## First launch

Install Node.js 24 or later. Local play uses the built-in SQLite driver. Hosted replicas use the PostgreSQL driver installed by npm.

```sh
git clone https://github.com/Kenkneeshio/VIBE_CODE_OPTCH.git
cd VIBE_CODE_OPTCH
npm ci
npm start
```

Open [Grand Line Table on this computer](http://127.0.0.1:4197). The checkout includes the searchable English card catalog and deck lists. A fresh clone loads card thumbnails from OPPP over the internet. To cache higher-resolution fronts for the playable decks, use the importer below.

## Playing

Open **My decks** to generate a 50-card list for a Leader, paste an existing OPPP list, or add cards by name and printing. An account can save multiple named decks and edit them later. Choose **Use for match** on a practice-ready deck to bring that exact list into a match against the built-in AI decks. Other catalog decks and unfinished drafts can be saved and exported for printing. General generation matches the Leader’s colors and a cost curve. Tournament restrictions and special construction effects require separate review.

**Copy for OPPP** and **Download .txt** keep line order, quantities and exact art codes, including mixed copies such as `2xOP01-025` and `2xOP01-025AA1`. The picker offers the alternate arts listed by OPPP, DON!! designs and print backs. Numbered alternates use OPPP’s own labels. The browser loads installed alternate printings by their exact print codes, with OPPP previews as a fallback. Refresh the print-label snapshot with `python scripts/sync_print_codes.py`. [OPPP Print](https://oppp.online/print)

- Choose a starter duel or open the catalog match table for 1v1 or 2v2. Each seat has a Leader, a 50-card deck and ten DON!!.
- Keep your opening hand or redraw once. Select a card in hand to inspect it and pay its cost. Select a friendly card to attach DON!! or declare an attack. Defenders can use active Blockers and discard character counters.
- Luffy can assign a rested DON!! once per turn. Zoro with an attached DON!! gives all friendly Characters +1000 power during his turn. The curated decks also support unconditional Rush and Blocker.
- Buddy Battle is the default 2v2 format. Partners defend each other on one shared battlefield. Store 2-on-2 is separately available for two-table scoring.
- Open **Card library** to search the full catalog by name, number, color, and card kind. The current playable decks contain 21 distinct card numbers. Broader effect support follows the [rules-engine plan](docs/rules-engine.md).

## Card data and artwork

The snapshot contains 2,969 distinct English card numbers from 62 Bandai series. Alternate printings share one rules record per printed number. Each record contains its printed name, category, cost or Life, power, counter, color, types, attribute, block, effect and Trigger. The inventory preserves reference punctuation for rules review. [Bandai card list](https://en.onepiece-cardgame.com/cardlist/) · [Catalog source record](data/catalog-source.json)

Card fronts come from printable OPPP sheets. The library loads local thumbnails when installed and otherwise requests OPPP previews. The inspector opens the full local front when installed. [OPPP print](https://oppp.online/print) · [Practice deck artwork source record](data/art-source.json)

### High-resolution library

The local master lives under `assets/card-art-hq/`. The `originals/` directory holds the exact standalone images returned by OPPP's signed-in high-quality export. Its `manifest.json` lists pixel dimensions, SHA-256 and missing print codes. The combined `catalog/library.json` links every printing to its image and its rules record, where applicable. The active game uses native-resolution WebP fronts in `public/art/` and small previews in `public/thumbnails/`. The same print code identifies all three files, including numbered alternative illustrations and DON!!.

The [artwork archive](archives/card-art/README.md) documents the original low-resolution files and how to restore them. To import a subsequent high-quality export, run `python scripts/install_oppp_originals.py <export.zip>` from the checkout. Run `python scripts/verify_oppp_library.py` to check coverage and hashes against the [library audit](assets/card-library-audit.json).

Open the [animated simulator and training workflow](public/benchmark-tables/opai-workflow/index.html) from the training monitor for the live run ledger, match lifecycle and checkpoint selection criteria.

For separate 1v1 and Buddy model training with public action history, see the [local training guide](docs/history-training.md).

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

[Simulator feature inventory and design decisions](docs/simulator-features.md) compares other One Piece clients, four-player tables and deck simulation tools. It records how future features should protect active gameplay during traffic spikes.

- [Rules-engine plan](docs/rules-engine.md) covers card and printing identity, aliases and traits, selectors, costs, targets, timing, choices, modifiers, replacements, battle, hidden information, errata, multiplayer seat binding, and promotion tests for playable abilities.
- [Effect inventory](docs/effect-inventory.md) maps every distinct bracketed term to its role and lists type references, quoted fragments, candidate operation families and example card numbers. To export the per-card audit, run `python scripts/effect_inventory.py --json inventory.json`.
- [Practice engine](engine.mjs) validates moves and resolves the two curated decks. Bots submit moves through the same action processor. Clients receive counts for hidden zones and their own hand.

## Accounts, saves and Android

By default, the Node server stores accounts, hashed opaque sessions, saved decks and matches in `runtime/table.sqlite`. Passwords use salted scrypt. Each account keeps one match, saved after each accepted move. Signing into an empty account carries over the guest's match. Signing into an account with an existing match restores that account's table. Email is the sign-in identifier. Inbox verification, password recovery and human multiplayer are future work.

The HTML/CSS/JavaScript client works at phone widths. The rules and database run on the server. A future Android WebView or native client can use the same JSON API. Relevant routes are `GET /api/setup`, `GET /api/state`, `GET /api/cards`, and `POST /api/{new,move,register,login,logout}`. New matches and moves include the last observed revision for stale-request detection. Account identity uses a same-origin HttpOnly session cookie.

## Hosting and scaling

[render.yaml](render.yaml) defines one Node web instance and a private PostgreSQL 17 database in Oregon. Applying the Blueprint provisions paid compute and database storage. Render supplies the public HTTPS address and routes clients to healthy instances. The application serves both the client and JSON API on that address. Set a custom domain to keep a stable endpoint for browsers and Android if you move hosts. [Render Blueprint reference](https://render.com/docs/blueprint-spec)

- Increase `numInstances` to add servers behind the same URL. All replicas must run compatible engine and catalog versions and use the same `DATABASE_URL`. Accounts, sessions, login counters, saved decks and match revisions share that database. Two servers receiving the same turn can commit it only once. The client can resume on any healthy replica.
- Each instance opens up to `PG_POOL_MAX` database connections (default 5). Budget for the maximum replica count, overlapping deployments, and administration. Before increasing capacity, measure move latency, database CPU, pool wait times and connection usage on the chosen cloud plan. Render also supports metric-based autoscaling on eligible workspace plans. [Render scaling](https://render.com/docs/scaling)
- Each replica limits concurrent API work to its pool size and reserves one slot for move requests when the pool has at least two connections. Waiting moves go first. Each queue accepts up to `API_QUEUE_LIMIT` requests (default 64) for up to one second. At capacity or timeout the server returns HTTP 503 with `Retry-After` before executing the action. Clients can retry the same move with its original revision. These controls cover application work after the request body arrives. The public page, setup data and static files bypass the queue.
- A saved idle table occupies database space. Live turns consume CPU and writes when submitted. High-volume Monte Carlo or deck simulations are a future workload. Run these on-device in a Web Worker or use a bounded job queue with dedicated worker compute and database connections. Record a result per job instead of saving every simulated turn to the live match table.
- The load balancer checks `/healthz`, which reads from the database. Keep `COOKIE_SECURE=1` on HTTPS. `TRUST_PROXY_HOPS` counts trusted addresses from the right of the forwarded client chain. Verify the ingress appends the client address at the configured position and prevents bypass. The default for a directly exposed server is zero.
- To serve art from a CDN, upload the extracted `art/` and `thumbnails/` directories under one public HTTPS prefix and set `ASSET_BASE_URL` to it. Keep the directory and filename case. The server redirects catalog artwork requests to the CDN. Installed alternate printings are served locally, with OPPP previews as a fallback.
- To host elsewhere, run `npm ci --omit=dev` and `node server.mjs` with `HOST=0.0.0.0`, `PORT`, `STORAGE_MODE=postgres` and the new `DATABASE_URL`. Use PostgreSQL's `pg_dump` and `pg_restore` to transfer the database. Quiesce writes during final cutover, retain the existing app domain for session cookies, and move the two artwork directories separately. Local SQLite play uses `GAME_DATA_DIR` on persistent storage.

### Migrate an existing SQLite table

Stop writes to the SQLite app. Set `DATABASE_URL` to an empty destination through your secret manager, then run the following command from a machine that can reach the database.

```sh
node scripts/migrate-sqlite.mjs runtime/table.sqlite
```

The importer opens the SQLite file read-only and commits accounts, password hashes, sessions, matches, decks and existing login counters in one PostgreSQL transaction. It preserves identifiers and revisions and refuses to merge into populated tables. Before routing traffic, check the reported row counts, sign in, open a saved deck and resume a match.

## Verification

```sh
npm test
python scripts/effect_inventory.py --check
```

Set `TEST_POSTGRES_URL` to a test database whose role can create schemas to run the two-server integration test. It creates and removes a unique test schema, migrates sample SQLite data, races moves and deck edits, stops one server, and drives 64 four-seat games through both replicas. `SCALE_TEST_SECONDS=30` repeats that traffic for 30 seconds.

The suite covers deck construction, combat, card timing, private zones, 1v1 duels, team-round scoring, saved games and stale actions. Run `npm run sim:formats` to regenerate the per-deck [format simulation results](public/format-results.json).

Grand Line Table is an unofficial fan project. One Piece and the One Piece Card Game belong to their respective rights holders.

### Codex opponents and reconnecting

On the catalog match table, select a Codex model under **AI opponent** to play the first seat against it. Both Astra options use low reasoning effort. Model access follows the server's Codex login. Each AI decision uses that account's allowance. The built-in AI runs locally.

To enable Codex on a trusted LAN server, set `GAME_CODEX_BIN` to the absolute path of the signed-in Codex CLI executable before starting the server. On Windows use the desktop executable in `$env:CODEX_APP_RUNTIME_CLI_PATH`. The training runner selects it automatically inside Codex. The game uses the Codex app-server JSON-RPC API and requests the selected model with low reasoning effort. Each decision receives the active player's view and a numbered list of game actions. The server checks the selected action against the saved revision before committing it.

The catalog table checkpoints every accepted move, including unresolved card prompts. Reopen the same URL in the same browser to resume. Guests need their session cookie. Starting a replacement match overwrites the current checkpoint.

### Match preparation for API and MCP players

A new catalog match opens in a saved ready room. The controlling client has one match session and can submit readiness for each seat. Use the same session cookie for all REST calls. Seats are p1 and p2 in a duel, or A1, B1, A2 and B2 in a team round.

1. Start the match, then GET `/api/catalog-match/briefing?seat=p2` (MCP tool `briefing`). The response includes every registered list, quantities, card text and stats, research instructions and that seat's saved plan.
2. An external player uses its own search tool, analyzes the matchup, and POSTs `/api/catalog-match/ready` with `revision`, `seat` and its `plan` including source links (MCP tool `ready`). For a server-run Codex seat, provide `model` instead of a plan. Human and built-in seats can accept without notes.
   For the HTTP rock-paper-scissors opener, pass `opener: "rps"` to `/api/catalog-match/start`. After every seat is ready and the countdown expires, POST `/api/catalog-match/rps` with `revision`, `round`, `seat` and `hand` (rock, paper or scissors). Send `automatic: true` instead of `hand` to use a local random throw. Read `lobby.rps` for locked seats, completed rounds and the next round number. The winner receives the usual first/second action. Buddy captains are A1 and B1.
3. Poll `state` (MCP `observe`). Gameplay unlocks two seconds after every seat accepts. The lobby survives browser reconnects. For later decisions combine the seat's briefing and strategy with its current observation and legal actions. Server-run Codex receives these together automatically.

Choose **Watch Codex vs Codex** under **Seat control** before dealing to let Codex prepare and play all seats. The model selector applies to each seat. Each controller receives its own plan and the legal actions for its current decision. Pause AI on the match table to stop scheduling further decisions.

The browser saves each seat's controller when you deal. On a mixed human and AI table, people see the public board and action log during an AI decision. Private choices and coaching notes stay in the recording until the game finishes. API hosts can pass `controllers` in seat order when starting a table. Use `?view=controller` to read or submit a decision for a designated external seat. The signed-in account configured by `GAME_DEVELOPER_OWNER_EMAIL` can request `?view=developer` on a table or recording. API tables created without a controller list retain shared host control.

Each card in a REST or MCP briefing includes a `classification` object with its card type, traits, colors, attributes, printed stats, keywords and the simulator's effect schema. Effects retain their categories, timings, conditions, actions, costs and target filters wherever defined by the engine. Missing printed numbers use null. The original effect and Trigger text are included alongside the classifications.

### Tournament preloads

The deck workshop and all catalog table seats search the tournament library by leader, player, event or location. The workshop groups lists by event and date and links to the published lists. These historical rosters retain the submitted quantities.

Run `python scripts/import-tournaments.py` to rebuild from the Limitless One Piece tournament index (Python requests and Beautiful Soup). The importer caches event pages under `.cache/limitless-events`. Run `node scripts/check-tournament-decks.mjs` for deck validation and seeded 1v1 and 2v2 completion checks across the imported library.

For Astra training, append `tournament 0` to the model and format arguments, e.g. `node scripts/train-codex.mjs gpt-6.2-astra 2v2 tournament 0`. Each numbered batch freezes 50 entrants, interleaves leaders, and schedules 100 games or team rounds with independent checkpoints and held-out evaluation.

### Match recordings

The server archives catalog duels, team rounds and starter practice games. Opening a new table keeps the previous recording. A successful move and its recording commit in the same database transaction. Signed-in accounts and guest sessions can read their own histories.

| Request | Result |
| --- | --- |
| `GET /api/recordings` | Recording IDs, formats and start times for the current session owner |
| `GET /api/recordings/{id}` | Ordered events with timestamps, acting seats, controller and move |
| `POST /api/catalog-match/act` | An external Astra controller can submit `controller: "gpt-6.2-astra"` and a short `reason` alongside its usual move. This attribution is supplied by the client. |

Server-hosted Astra opponents submit the legal move and a short tactical reason together. The built-in AI, browser client and external controllers have separate labels. On a shared device the seat identifies the player. The stdio MCP simulator writes one JSONL file per game under `GAME_DATA_DIR/mcp-recordings` (default `runtime/mcp-recordings`). The standalone browser simulator stores its journal in this browser's IndexedDB. Use `await window.opSim.recording()` to read the current browser simulation.

The fixed Astra mirror benchmark saves every accepted action. Its export includes deck manifests and seeds in `scripts/astra-mirror-30.json`, the acting seat, controller, decisions, and a replay-verified winner. Forced moves have a single legal option. Astra choices made before tactical reasons were enabled have no recorded rationale.
## Developer simulations

Open **Developer simulations** from the match table, deck simulation page or home page. Choose the decks and controller for each seat, the format, the seed, and 1â€“100 rounds. A 1v1 batch can alternate who starts. Store 2-on-2 uses a coin flip at each table and alternating table priority. The same seed, local policy versions, card database and engine revision reproduce a local run.

Local OPAI batches use no model tokens. Selecting Astra AI uses the existing signed-in Codex app-server, including prematch research and a model decision for each of its moves. On the host computer, set GAME_CODEX_BIN to the signed-in executable. For remote access to model-backed batches set GAME_DEVELOPER_OWNER_EMAIL to the game account permitted to launch them. A local OPAI batch needs no Codex configuration.

The page updates results by round and provides a JSON summary and an NDJSON action log. Every action records the round and seed, table, turn, seat, controller version, legal choice count, command, rationale and resulting Life, hand, field and deck counts. Stop batch finishes an in-flight model call before stopping. Closing the browser leaves the worker running. Results and logs persist under GAME_DATA_DIR/developer-runs on the host.

The same controls are available over HTTP using a session cookie. GET /api/developer/options lists available controllers. POST /api/developer/runs accepts format, seed, rounds, first and seats. Each seat contains name, OPPP deck text in text and a version returned by the options endpoint, or gpt-6.2-astra when enabled. Seat order is p1, p2 for duels and A1, B1, A2, B2 for teams. GET /api/developer/runs/{id} returns results. Append /recent or /actions for recent decisions or the full log. POST an empty JSON object to /api/developer/runs/{id}/stop to stop. One worker runs at a time per server process.
