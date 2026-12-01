# Developer simulation controls

The two-seat preload simulation runs on the Simulation page. The browser and the stdio MCP server use the same engine and policies. Each browser tab and each MCP process owns its own game. The starter practice API supports 1v1. The catalog table supports both 1v1 and 2v2.

## Connect an MCP client

Set the command to `node` and pass the absolute path to `scripts/sim-mcp.mjs` as its only argument. Transport is stdio. No API key is needed. Call `audit` for leader IDs and missing catalog identities. Call `start` with p1, p2 and a seed, then `observe`. Submit a legal actionId and the observed revision with `act`. Use `step` for one AI decision, `finish` for the result, and `trace` for moves and rejected requests. Use `statistics` for per-deck results and `start_variant` for a promoted experimental build. Starting another game clears the prior trace. Save the trace before replacing or closing the session.

In the browser console, `opSim.start("OP18-001","OP18-060","pilot")` starts a reproducible game. Use `opSim.observe()`, `opSim.act(revision, actionId)`, `await opSim.step()`, and `opSim.trace()` to inspect and control the visible game. The debug log shows the last 80 decisions. The developer API controls both seats and exposes the current decision maker's view.

The separate practice server supports GET /api/state and POST /api/new and /api/move. Use the same session cookie across requests. See the server route and integration tests for the practice move payloads.

## Benchmarks

Run `node scripts/benchmark-sim.mjs` for the paired baseline, one-card variant and one-ply DON!! trials. Run `node scripts/confirm-sim.mjs` for paired validation of all nineteen list changes and Karoo's opening policy. Reports are in data/simulation-results.json and data/simulation-confirmation.json. A simulator win rate describes these agents, decks, opponents and seeds. Registry coverage and reaching a winner do not establish card-by-card rules conformance.

The bundled runtime originates from daavoo/open-optcg commit d166a66ea01037cf336b71933de5a3420fa06153. It contains GameService, RegistryRulesAgent and their dependencies. Licenses are in public/vendor/open-optcg. Local card and policy extensions live in public/preload-engine.mjs.


## Full-catalog timing and controls

Open `/catalog-table.html` for a two-seat game with OPPP lists, or click **Play at catalog table** from the deck editor. The active seat can select a legal action or have the bot decide. For a custom arrangement, target combination or DON!! transfer, the decision details expose the current prompt and accept a structured engine command. The server preserves the game and pending decision in SQLite or PostgreSQL. Both seats are controlled by the same account or guest session.

Use the MCP tool `start_catalog` with `one` and `two` (OPPP text) and a `seed`. The existing observe, act, step, finish and trace tools then control this match. `catalog_command` accepts an engine command and expected revision. For the visible browser session, use GET `/api/catalog-match/state`, POST `/api/catalog-match/start` with the two lists, POST `/api/catalog-match/act` with the observed revision and an actionId or command, and POST `/api/catalog-match/bot` with the revision. GET `/api/catalog-match/coverage` lists catalog entries missing schemas or failing schema validation.

The catalog rules backend is built at npm install time from [corycunanan/optcg-sim](https://github.com/corycunanan/optcg-sim/tree/a12178c22e9a93ccd4e05727ea241f2ba457249c), pinned to the tested commit. Git, tar and network access to GitHub are required for a fresh install. The bundle stays in the server's local build cache. Run `node scripts/build-catalog-engine.mjs` to populate a missing cache. The client-side preload AI and its seeded benchmark remain available in Simulation.

To repeat the 619-card exercise, run `node scripts/check-catalog-cards.mjs`. It uses controlled hand, Life and DON!! arrangements to enter the printed windows. Run `node scripts/check-catalog-leaders.mjs` for full matches with the 40 affected Leaders. Run `node scripts/check-catalog-matches.mjs` for every pairing of the 19 preloads, going first and second, for a total of 342 games.

The timing regressions in `test/catalog-timing.test.mjs` check targeting, costs, power duration, Life triggers, end-of-turn effects, alternate wins and deck order. Doflamingo OP01-073 returns all five cards in the chosen order to the same end of the deck. The browser offers both destinations for that choice. [Bandai's OP01 Q&A](https://en.onepiece-cardgame.com/pdf/qa_op01.pdf)

### Expansion verification

The 619 IDs in `data/catalog-expansion.json` comprise 524 cards with authored effects and 95 with empty effect and trigger fields. Controlled board states exercised 539 Main-phase plays, 42 Counter Events and 135 damage-to-Life triggers, including their immediate decision prompts. A card with multiple timing windows contributes to more than one count. The 40 Leaders were also exercised in full games. Include the expansion checks locally with `npm run test:catalog`; CI runs them on pushes and pull requests.

In the pinned upstream checkout, we ran the worker test files selected by references to these card IDs, including counter windows, replacement effects, duration and replay fidelity. 3,017 checks passed and six were skipped. Read fixture files as the Git blob bytes: Windows line-ending conversion changes the expected replay hashes. These runs supplement the in-repo tests for the adapter, persistence and specific card interactions.


## Buddy Battle

The catalog API and MCP tool `start_team` default to Buddy Battle for four seats. Use the OPPP lists in `public/buddy-decks.json`. One revision covers the entire shared match. Observations include the active seat, four public fields, both allied hands and the legal choices. Developer batches support four-seat simulations using the local `buddy-v1` policy or enabled Astra seats. Earlier Store matches resume under their original rules.

## Store 2-on-2

Start a Store team round with MCP tool `start_team` and `ruleset="store"`. Supply the four OPPP lists as `a1`, `b1`, `a2`, `b2`, a seed, and a positive round number. The existing observe, act, catalog_command, step, finish and trace tools apply to the active table. The HTTP equivalent uses POST `/api/catalog-match/start` with `format="2v2"`, `ruleset="store"`, `round`, and lists `one`, `two`, `three`, `four` in the same order. Omitting format starts a 1v1 duel for earlier clients. The state and move endpoints preserve both duels under one account or guest session. Use the current round revision and offered action ID.

`npm run sim:formats` rebuilds `public/format-results.json` with deterministic seeds. The 1v1 suite pairs every preloaded deck against every other deck with both starting positions. The team suite exercises each eligible partnership in both priority assignments against a four-distinct-Leader lineup. The recorded duel wins and team wins measure different outcomes. The team report counts each deck’s appearances and gives its individual table record as well as its team’s round record.
