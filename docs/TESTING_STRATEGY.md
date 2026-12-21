# Testing Strategy

Last updated: 2026-12-21. Rule: a feature is not done until its acceptance test (REQUIREMENTS_CHECKLIST.md) passes, and mandatory ones pass again against the live URL. The Engineering score (15) explicitly looks at contract tests and unit tests, so they are first-class deliverables with a visible `npm test`.

## Layers
1. **Unit** (Vitest): cricket rules (extras, legal balls, overs string, run rate), bucket and scoring table, rate limiter window, moderation rules, numeric validator, prompt builders, seeded RNG determinism.
2. **Integration** (Vitest + real Postgres, no database mocks): transactions, constraints, simulator tick, settlement, replay query, auth and role middleware, retention job.
3. **Contract tests**: one test per required endpoint in `docs/API_CONTRACT.md`, using the real HTTP server and the shared zod schemas; they assert exact required shapes (`{status:"ok"}`, `{token,user}`, `{balls:[...]}`, `{answer}`, `type:"ball"` with integer `seq`).
4. **Scenario and load scripts** (`tools/loadtest`, Node + `ws`): run locally and against the live URL.
5. **E2E** (Playwright, few): signup, watch a ball arrive, predict, chat, ask; axe accessibility scan; widths 360, 768, 1280.
6. **Fault injection**: fake LLM that hangs, errors or returns garbage; database failure during a tick; socket killed mid-replay.

## Scenarios that mirror the evaluator (must exist before M3 closes)
| Scenario | Script | Pass condition |
|---|---|---|
| 50 concurrent WS clients, 5 minutes, on the live URL | `loadtest:fanout` | Every client gets every `seq` once, in order; for each ball, spread between first and last client receipt, and commit-to-receive, under 1 s |
| Random disconnect and reconnect with `since` | `loadtest:chaos` | Per client the received seqs are contiguous with no duplicates and missed balls arrive before live ones |
| Handoff race: reconnect while balls arrive, `since=0` and stale `since` | `loadtest:replay` | No gap in 1,000 iterations |
| Concurrent predictions | `test:predict-race` | 20 parallel posts from one user for one over: exactly one 201; a prediction racing the first ball is accepted xor rejected |
| Settlement | integration | Points match hand-computed table; settling twice changes nothing; voided over at innings end |
| Chat rate limit | `test:chat-rate` | Messages 1 to 5 pass, 6th in 10 s gets 429, window slides, other users unaffected |
| Moderation | corpus tests | Abuse corpus 422; benign corpus 201; with the LLM down, rule hits still 422 |
| Ask grounding | golden set | "Who is the top scorer?" and similar match SQL-computed values; invented-stat prompts and out-of-scope questions refused |
| AI never blocks | fault injection | Provider hangs 30 s: tick cadence and WS latency unchanged |
| Feed liveness | `soak:sim` | 30 minutes on the live host: max inter-ball gap under 3 s, seq contiguous |
| Auth and roles | contract tests | Fan token on `/simulate` 403; tampered token 401; no token 401 |
| Cold start | manual plus script | After forcing a sleep, first request on the live URL recovers and the simulator resumes within a minute |

## Invariant checker
A script that, for any match, recomputes score, wickets, legal balls, overs and run rate from raw ball fields and compares with stored cumulative fields, and checks seq contiguity. Run in CI on simulator output and against production data before submission.

## Test data
The simulator accepts a seed so tests are deterministic. Tests never call a real LLM; they use a fake provider. A small live smoke test of each real provider is run manually.

## CI gate
typecheck, lint, unit, integration (Postgres service container), build, secret scan. Deploy only from a green `main`.

## Pre-submission checklist
Run the whole scenario suite against the live URL, run the invariant checker on production, and keep results in DEVELOPMENT_LOG.md.
