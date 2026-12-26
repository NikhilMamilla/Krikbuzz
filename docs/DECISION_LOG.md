# Decision Log

Last updated: 2026-12-21.

## Change process
Any engineer may propose a change in `docs/proposals/<topic>.md` (problem, proposal, trade-offs, effort, risk to mandatory requirements). It is accepted only if it improves correctness, reliability, security, evaluation outcome or explainability at acceptable cost. Accepted changes update this log and the affected docs.

## Decisions
| ID | Decision | Reason | Status |
|---|---|---|---|
| D1 | Single deployable service serves API, WS and built SPA | One origin, one deploy, fewer failure points | Accepted |
| D2 | Fastify + raw `ws` | Control over `since` handshake and backpressure; plain WS for the test client | Accepted |
| D3 | PostgreSQL as only source of truth | Locks, constraints, transactions | Accepted |
| D4 | scrypt + JWT; role re-checked in DB for admin routes; WS and reads need no token | No native deps; live feed independent of hashing cost on a tiny CPU | Accepted |
| D5 | Cumulative innings state stored on every ball row | Self-contained replay, easy invariant tests | Accepted |
| D6 | WS connect: subscribe, replay from DB, drain buffer with `seq` dedupe | Closes the replay/live race | Accepted |
| D7 | Prediction lock via row lock (`FOR UPDATE` writer, `FOR SHARE` predictor) | Deterministic lock-at-over-start | Accepted |
| D8 | Predictions settled in the transaction that completes the over | Atomic, idempotent | Accepted |
| D9 | Commentary: seeded lookahead, one batched call per up to 6 balls, only while viewers are present, template otherwise, AI upgrade message | Free quotas cannot cover 29k calls a day for six weeks; never blocks the feed | Accepted by product owner; batch size superseded by D44 |
| D10 | Ask the match: SQL snapshot, JSON answer, numeric validator, fixed refusal | Grounding that can be tested | Superseded by D45 |
| D11 | Moderation: rules first, LLM second; rule hits always 422 | Abuse test passes even when AI is down | Accepted |
| D12 | Redis fan-out (G1) designed via `EventBus` but not deployed | Free host cannot run two instances (750 free hours a month, one service) | Accepted |
| D13 | Demo alternates innings 1 and 2; `round` increments; `seq` never resets | Looks like real matches, safe for tests that hard-code `innings` 1 or 2 | Assumed |
| D14 | `over` is zero-based; `ball` is legal balls bowled in that over after this ball | Convention choice; tests read these fields from our own payload | Assumed |
| D15 | Chat sent over HTTP, received over WS | 422 and 429 are HTTP concepts | Assumed |
| D16 | Chunked replay (500 rows) and `/balls` capped at 5,000 per call | `since=0` must not blow memory | Accepted |
| D17 | Only `ball` messages carry top-level `seq`; commentary updates use `ballSeq` | A test that checks ordering on every message with `seq` stays correct | Accepted |
| D18 | Host: Render free + Supabase free + external pingers | No card, no credits available; only path with Node and Postgres | Accepted by product owner, risks in DEPLOYMENT_GUIDE.md |
| D19 | Retention: demo balls older than 7 days pruned hourly | Supabase free is 500 MB | Accepted |
| D20 | `GET /api/matches` returns `{matches:[...]}`, leaderboard returns `{leaderboard:[...]}` with `points` and `score` both present | Shapes not given in the statement; wrapper style matches `{balls:[...]}` | Assumed |
| D21 | No Co-Authored-By or tool attribution in commits; README still carries an honest AI usage log | Product owner preference plus submission requirement to document AI usage | Accepted |
| D22 | Both neighbouring buckets count as adjacent for 3 points | "3 for the next one" read as adjacent bucket | Assumed |
| D23 | Bonus order: G2 summary, voice Ask, PWA offline scorecard, wicket push; extras only after all are verified | Cheapest points first; bonus counts only if working live | Accepted |
| D24 | M0: plain `pg` plus numbered SQL migrations; query library (Kysely) decided at the start of M2 | Risky queries are raw SQL anyway; fewer dependencies, easier to explain | Accepted (M0 review item 1) |
| D25 | M0 schema integrity checks (total_runs = runs_bat + extra_runs, wicket/dismissed pairing, cascades, 20-over limit, value lists, chat body 1..500) | Bad rows stopped at the source; makes the invariant checker simpler | Accepted (M0 review item 2) |
| D26 | Database URL on Render must be the Supabase session-mode pooler (not the direct host, not transaction mode) | Direct host may be IPv6-only; transactions with FOR UPDATE need session semantics | Accepted; verified 2026-12-21 (the pooler works from Render) |
| D27 | Test logins (admin and fan) are public in the README and seeded at boot from env | Evaluators need an admin to test `simulate`; demo stop is blocked (409) so the blast radius is small | Accepted |
| D28 | M1 accepted: scrypt with stored parameters, `jose@5` HS256 with pinned algorithm, role re-read from DB on admin routes, JWT_SECRET required everywhere, seeded accounts reset only when the env password changes | Small, explainable, secure enough for the scope | Accepted |
| D29 | Auth rate limits must tolerate one evaluator IP: 600 per minute per IP, 20 failed logins per minute per email | Hidden tests sign up many users from one IP; public test accounts must not be lockable by a few wrong passwords | Accepted (M1b) |
| D30 | Hash cost chosen by measurement on a 0.1 CPU container (never below N=2048), queue waits up to 25 s before 503 | Burst of 50 signups and logins must succeed on the free host | Accepted (M1b) |
| D31 | Seeding runs after the server starts listening | Health must answer immediately after a cold start | Accepted (M1b) |
| D32 | M1b accepted: SCRYPT_N=2048 (measured), migrations stay before listen, seed after listen, `r` stays 8 | Passes 50 signups plus 50 logins at 0.1 CPU; schema must exist when the port opens | Accepted |
| D33 | Deploy via a Render Blueprint (`render.yaml`, secrets entered by the owner in the dashboard) plus a GitHub Action pinger and UptimeRobot | Fewer manual clicks, repeatable, no secrets in the repo | Accepted (M0b) |
| D34 | The Supabase project is in Tokyo (about 70 ms per query from Render), so the ball write path must use few round trips, and `/api/health/details` must report database latency | Every ball is written every 2.5 s; each extra round trip costs about 70 ms of the tick budget | Accepted (M2) |
| D35 | M3 accepted: ring buffer (500) plus database replay in chunks of 500, replay cap 2,000 balls with a truncated hello, at most 4 concurrent database replays, close codes 4400, 4404, 4408, 1012, 1013 | A client with `since=0` must not stall a 0.1 CPU host; reconnect storms must not overwhelm the database | Accepted |
| D36 | Non-ball WebSocket messages (`prediction_window`, `leaderboard`, later `chat`, `commentary`, `innings_summary`) carry no top-level `seq` and are never replayed; clients fetch state over HTTP on connect | Keeps the ball ordering guarantee simple and testable (D17) | Accepted |
| D37 | A prediction window for over N+1 opens when over N starts and locks when the first ball of N+1 is written; any not-yet-started over of the current innings may be predicted; over 0 of the next innings opens during the last over | Gives fans about 15 s per window; tolerant of different test strategies | Assumed |
| D38 | `predictions.placed_after_seq` is stored and the lock is a row lock on the match row, so the lock-at-over-start guarantee is checkable from the data | Walkthrough proof of the race; invariant for tests | Accepted (M4) |
| D39 | Leaderboard is all-time per match, includes every user with at least one prediction, `points` equals `score`, tie-break by earlier last scoring time | Demo loops forever; statement does not name the field | Assumed |
| D40 | M4 accepted: rules in `packages/shared`, row lock plus `placed_after_seq`, settlement in the ball statement | Race test 500 iterations clean, control catches violations | Accepted |
| D41 | Placing a prediction must be one round trip, and the ball writer gets its own small connection pool | A prediction burst must not delay balls; 5 round trips at 74 ms on a 5-connection pool can | Accepted (M5 part A) |
| D42 | Chat rate limit counts every well-formed attempt, checked before moderation | A slow moderation call must not let the sixth message through | Accepted |
| D43 | Moderation: rules block at once; LLM check has about 1.5 s and fails open; model IDs are chosen with `llm:check`, not guessed | Chat stays usable when free LLM providers are slow or down | Accepted |
| D44 | Commentary asks for about 24 upcoming balls per call (configurable, was 6), and every AI feature has its own share of each provider's daily allowance. Supersedes the batch size in D9 | Free daily limits are far lower than D9 assumed (about 500 requests a day reported for the first provider). Six balls per call is 240 calls per viewed hour, 24 is 60; without shares commentary could use up what moderation and Ask need | Accepted (M6) |
| D45 | "Ask the match": the model only chooses one query from a fixed list; SQL computes the values and the server writes the sentence. Supersedes D10 | A check that every number appears in the snapshot cannot catch a real number attached to the wrong player. The cost: an unusual question gets the fixed refusal. The model could still map an off-scope question to a valid query, so a rule check for other competitions, years, unknown names, opinions and forecasts runs whatever the model says | Accepted (M6) |
| D46 | The ring holds 2,500 balls (was 500), more than the longest replay (2,000), and replays are sent in turns of 50 balls, one turn per pass of the event loop. Supersedes the ring size in D35 | 50 sockets with `since=0` did not all get a hello within 10 s on the live server. Measured in bursts of 50 at 10% and 25% CPU: before, no burst of 24 was complete; with the bigger ring alone it was worse (at most 4 of 50), because a replay from memory never pauses; with both, all 24 bursts were complete | Accepted (26 Dec) |

## Open questions
| ID | Question | Default if unanswered |
|---|---|---|
| O1 | Do the hidden tests expect 200 or 201 on creates, and what exact shapes for matches list and leaderboard? | Tolerant choices in D20 and API_CONTRACT.md |
| O2 | Exact free model IDs available today on Google AI Studio, NVIDIA and OpenRouter (names change often) | Read from env; verify at M6 |
| O3 | Does Render ask for card verification when creating the web service? | Resolved 2026-12-21: Render needed no card for the free web service |
| O4 | NVIDIA credits actually remaining on the account | Treat NVIDIA as the second provider, not the first |
