# M2: Live feed, cricket rules and simulator (prompt for the implementation engineer)

## Context
M0 to M1b and the deployment preparation are accepted. Read `docs/RULES.md` first (binding), then `ARCHITECTURE.md` (data model, ball pipeline, simulator sections), `docs/API_CONTRACT.md` (ball object, matches, balls, simulate), `docs/DECISION_LOG.md` (D13, D14, D16, D17, D19, D20), `docs/REQUIREMENTS_CHECKLIST.md` (M2.x) and `docs/TESTING_STRATEGY.md`. This milestone is worth 12 points directly and carries the 20-point realtime test, because everything the evaluators watch is a ball produced here. The scoreboard must be correct to the ball.

Hosting facts that shape the design: the app runs on one Render free instance (0.1 CPU, 512 MB, sleeps without traffic) against Supabase Postgres in Tokyo, so each database round trip costs about 70 ms. Keep the number of round trips per ball small and measure it.

First action: `git status`; commit any pending documentation changes with a clear message.

## Objective
An always-live demo match `demo`: a deterministic-quality cricket simulator that writes one correctly sequenced ball at least every 3 seconds forever, survives restarts and sleep, exposes matches and balls over HTTP, and shows a correct live scoreboard in the web app. WebSocket fan-out is M3; do not build it, but publish every committed ball on an in-process `EventBus` that M3 will consume.

## Scope
1. **Cricket rules engine** (pure TypeScript functions, no I/O, in its own module, heavily unit tested). Given the previous cumulative state and a delivery outcome, compute the next state. Rules to implement exactly as in the docs:
   - `over` is zero-based; `ball` is the number of legal balls in that over after this delivery (D14). `overs` string is `floor(legalBalls/6) + "." + legalBalls%6`; `runRate = round(runs*6/legalBalls, 2)` (0 when no legal ball yet).
   - Wides and no-balls are extras, add one penalty run (plus any runs run), are **not** legal balls, and do not advance the over. Byes and leg-byes are legal. Wickets happen only on legal balls. `totalRuns = runsBat + extra.runs`.
   - An over ends at 6 legal balls. An innings ends at 20 overs or 10 wickets. Strike rotates on odd runs and at the end of an over. A dismissed batter is replaced by the next in order. Bowlers rotate by over with no bowler bowling consecutive overs and no more than 4 overs each.
   - Fictional teams and players only (no real people or clubs).
   - Outcome generation uses a seeded PRNG keyed by `(matchId, seq)` so a given seq always produces the same outcome (reproducible tests, safe re-run after a crash). Use a realistic distribution (mostly 0 to 4, some sixes, about 4 percent wides or no-balls, wickets about 4 to 5 percent of legal balls, adjusted so innings usually reach a plausible total).
   - Template commentary: a pure function that builds one line from that ball's own fields only (never other balls, never player history). Store it with `commentary.source = "template"` for now; AI replaces it in M6.
2. **Ball write path**. In one transaction: lock the match row `FOR UPDATE`, read the last ball (or have it joined into the first query), compute the next state from that row, insert the ball with `seq = last_seq + 1` and the cumulative columns, commit, **then** publish on the `EventBus`. Aim for the fewest round trips you can (report the count and measured time per ball against the local database and, if you can, with an artificial 70 ms latency to emulate Tokyo). Include the match's `round`, alternating innings 1, 2, 1, 2, with `round` incrementing after innings 2 and `seq` never resetting (D13). When an innings ends the next ball starts the next innings immediately; there must be no gap longer than one tick, because the requirement is at least one ball every 3 seconds forever.
3. **Simulator service**:
   - Runs inside the server process for the `demo` match when enabled by config (default on in production). Tick target about 2.5 s with a hard ceiling under 3 s, using a drift-correcting timer, never `setInterval` stacking.
   - Overlap protection: skip the tick if the last ball is newer than 60 percent of the tick interval (two instances during a deploy must not double-write). The unique `(match_id, seq)` constraint is the final safety net: on a unique violation, re-read and continue.
   - Resume after restart or after Render sleep: continue from the last stored ball. If the last ball is old, do not try to "catch up" with a burst; just continue with the next seq at the normal cadence.
   - Never crash on a database error: log, back off, retry.
   - Graceful stop on shutdown.
4. **HTTP endpoints** (exact paths and shapes from `docs/API_CONTRACT.md`; no auth needed for reads):
   - `GET /api/matches` returns `{matches:[...]}` with the demo match and its current score summary.
   - `GET /api/matches/:id` (extra) returns one match with the current state. Unknown id returns 404 `MATCH_NOT_FOUND`.
   - `GET /api/matches/:id/balls?since=<seq>` returns `{balls, hasMore, nextSince}` with balls strictly after `since`, ascending by seq, capped at 5,000 per call (D16). `since` missing means 0; a non-integer or negative `since` returns 400. Responses must never include a ball that has not been committed.
   - `POST /api/matches/:id/simulate` (admin only, replacing the M1 stub): body optional `{action: "start" | "stop" | "fire"}` (default `fire`). `fire` writes one extra ball now, still under the lock and respecting the sequencing, and returns 200 with that ball. `start` returns 200 (already running is fine). `stop` on `demo` returns 409 `DEMO_ALWAYS_LIVE`. Unknown match returns 404. Still 401 without a token and 403 for a fan.
5. **EventBus**: a small interface (`publish(matchId, ball)`, `subscribe(matchId, handler)` returning an unsubscribe function) with an in-memory implementation and tests (ordering, unsubscribe, a throwing handler does not break others or the simulator). M3 builds the WebSocket hub on it; leave a clear seam so a Redis implementation could replace it.
6. **Retention**: an hourly job that deletes `demo` balls older than 7 days in small batches, never touching the newest ball and keeping cumulative state valid (each row stores its own cumulative state, so pruning old rows is safe; prove it with a test). It must run only on one instance at a time (advisory lock) and never block the simulator. Chat trimming comes with M5.
7. **Health details**: extend `/api/health/details` with simulator status (running, last seq, last ball age in ms, round, innings), the database round-trip time in ms (a cheap `SELECT 1`), and uptime. `/api/health` stays exactly `{"status":"ok"}`.
8. **Invariant checker**: a function and a CLI (`npm run check:invariants -- <baseUrl> [matchId]`) that reads a match's balls through the public API and verifies: seq values are strictly increasing and contiguous within the returned window; per innings the cumulative runs, wickets and legal balls equal the recomputation from the individual balls; `totalRuns = runsBat + extra.runs`; overs and run rate follow the formulas; at most 120 legal balls and 10 wickets per innings; no legal ball count above 6 in an over; wides and no-balls are never legal; round and innings progress as specified. Use it in tests against the database and make it usable against the live site.
9. **Web (Live tab)**: mobile-first scoreboard (team names, runs/wickets, overs, run rate, innings and round), the current over's balls as chips, and a ball-by-ball feed (newest first) with the commentary line. For M2 fetch with `GET /balls?since=` and poll every 2 s while the tab is visible and the page is focused (pause when hidden); M3 replaces this with the WebSocket. Loading skeleton, empty state ("Waiting for the first ball"), and error state with retry. Announce new balls to screen readers politely without flooding (a single `aria-live="polite"` region updated at most once per few seconds). Keyboard reachable, visible focus, readable contrast, no layout shift when the score updates. No new UI libraries.
10. **Tests** (real Postgres, no database mocks): rules engine table tests for every rule above and the edge cases (last ball of the over is a wide, a wicket on the last legal ball of the innings, tenth wicket mid-over, 20th over end, strike rotation, bowler limits); a property test that simulates tens of thousands of balls over many seeds and runs the invariant checker on all of them; two writers racing on one match produce contiguous unique seqs; the overlap-skip rule; resume after a simulated restart; simulate endpoint role and status behaviour; `/balls` semantics (`since`, ordering, cap, `hasMore`, `nextSince`, bad input); EventBus behaviour; retention keeps the newest ball and a valid state; health details fields.
11. **Docs**: update `docs/API_CONTRACT.md` where reality differs, `ARCHITECTURE.md`, `docs/WALKTHROUGH_NOTES.md` (ball journey and key files table filled in), `README.md` feature status, `docs/DEVELOPMENT_LOG.md`, and `docs/proposals/` for any objection.

## Out of scope
WebSocket hub and replay (M3), predictions (M4), chat (M5), any AI call (M6), push, PWA, Redis. Do not build ahead.

## Hard rules
Everything in `docs/RULES.md`. Commit frequently: one small commit per step (rules engine, commentary template, write path, simulator, endpoints, EventBus, retention, health details, invariant checker, web, tests, docs), each passing typecheck, lint and the tests that exist then. Never `--no-verify`, no attribution lines or tool names anywhere, no secrets, nothing claimed that you did not run. Required endpoint paths and field names are fixed; do not rename or reshape the ball object beyond what the contract says.

## Acceptance
- typecheck, lint, test and build pass; paste real results.
- Run the server for at least 10 minutes against the local database; then run `npm run check:invariants -- http://localhost:3000 demo` and paste the result. Paste the measured ball cadence (min, median, max gap between consecutive balls) and the round-trip count and time per ball, plus the same with 70 ms artificial database latency if you can emulate it.
- Restart the server in the middle of a run and show the sequence stays contiguous and continues.
- Browser check on the dev server: the scoreboard changes by itself, empty, loading and error states appear, the over chips and the feed are correct. Report what you actually saw.
- Show that two servers started against the same database do not double-write.

## Report back
1. What was implemented (files, full commit list).
2. Commands run and real results, including failures.
3. Deviations and decisions for me.
4. Not verified, risks.
5. Objections or improvements.
6. Suggested next task.
