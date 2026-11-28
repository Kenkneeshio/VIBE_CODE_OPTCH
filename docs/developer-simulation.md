# Developer simulation controls

The two-seat preload simulation runs on the Simulation page. The browser and the stdio MCP server use the same engine and policies. Each browser tab and each MCP process owns its own game. The original two-to-four-seat practice mode uses the existing server API.

## Connect an MCP client

Set the command to `node` and pass the absolute path to `scripts/sim-mcp.mjs` as its only argument. Transport is stdio. No API key is needed. Call `audit` for leader IDs and missing catalog identities. Call `start` with p1, p2 and a seed, then `observe`. Submit a legal actionId and the observed revision with `act`. Use `step` for one AI decision, `finish` for the result, and `trace` for moves and rejected requests. Use `statistics` for per-deck results and `start_variant` for a promoted experimental build. Starting another game clears the prior trace. Save the trace before replacing or closing the session.

In the browser console, `opSim.start("OP18-001","OP18-060","pilot")` starts a reproducible game. Use `opSim.observe()`, `opSim.act(revision, actionId)`, `await opSim.step()`, and `opSim.trace()` to inspect and control the visible game. The debug log shows the last 80 decisions. The developer API controls both seats and exposes the current decision maker's view.

The separate practice server supports GET /api/state and POST /api/new and /api/move. Use the same session cookie across requests. See the server route and integration tests for the practice move payloads.

## Benchmarks

Run `node scripts/benchmark-sim.mjs` for the paired baseline, one-card variant and one-ply DON!! trials. Run `node scripts/confirm-sim.mjs` for paired validation of all nineteen list changes and Karoo's opening policy. Reports are in data/simulation-results.json and data/simulation-confirmation.json. A simulator win rate describes these agents, decks, opponents and seeds. Registry coverage and reaching a winner do not establish card-by-card rules conformance.

The bundled runtime originates from daavoo/open-optcg commit d166a66ea01037cf336b71933de5a3420fa06153. It contains GameService, RegistryRulesAgent and their dependencies. Licenses are in public/vendor/open-optcg. Local card and policy extensions live in public/preload-engine.mjs.
