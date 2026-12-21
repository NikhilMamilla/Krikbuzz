# M4: Predictions and leaderboard (prompt for the implementation engineer)

## Context
M3 is accepted. Read `docs/RULES.md` first (binding), then `docs/API_CONTRACT.md` (Predictions, Leaderboard, WS messages), `ARCHITECTURE.md` (predictions and ball pipeline sections), `docs/DECISION_LOG.md` (D13, D14, D17, D22 and the new D35 to D38), `docs/REQUIREMENTS_CHECKLIST.md` (M4.x), `docs/proposals/M2-review.md` (the single-statement ball write) and the current `ballStore.ts`, `simulator.ts`, `hub.ts`. This milestone is worth 15 points: locking, scoring and "no double predictions" are tested directly, and the walkthrough will probe the lock-at-over-start race.

The requirement, verbatim: before each over, fans predict the runs bucket (`0-5`, `6-10`, `11+`) for the next over. The prediction is locked when the over starts, one prediction per fan per over, scored after the over (10 points for the right bucket, 3 for the next one), with a live leaderboard.

First action: `git status`; commit pending documentation changes with a clear message. Then fix the flaky wall-clock assertion in `simulator.test.ts` ("steady tick", failed under load in M3) so it does not depend on real elapsed time (use fake timers or a counted-tick assertion); commit that separately.

## Semantics (decided, implement exactly)
- `over` is zero-based and means the same as `over` in the ball object. `round` is not in the request body; the server derives it.
- **Open target**: an over of the match's *current innings and round* that has no ball yet (no row in `balls` for that `(round, innings, over_idx)`), with `over` in 0..19. Predicting several overs ahead is allowed. **Locked**: an over that already has a ball, or is past: 409 `PREDICTION_LOCKED`. A target in an innings that is not the current one: 409 `INNINGS_NOT_ACTIVE`, except that while the current innings is in its last over (over 19, or fewer than 10 wickets down with the over index 19), over 0 of the *next* innings is also open; its round is `round + 1` when the current innings is 2, otherwise the same round. Invalid body or out-of-range numbers: 400 `VALIDATION_ERROR`. Unknown match: 404. No or bad token: 401.
- **One per fan per over**: unique `(user, match, round, innings, over)` (already in the schema). A second request returns 409 `ALREADY_PREDICTED` and keeps the first; it must be decided by the unique constraint (`ON CONFLICT DO NOTHING` and check), not read-then-insert.
- **Lock race, provably correct**: a prediction must never be accepted for an over whose first ball committed before the prediction. The prediction statement must hold a row lock on the match row (`FOR SHARE`, inside the same statement or a transaction that also inserts) so that it and the ball writer's `UPDATE matches ... WHERE last_seq = ...` serialise: either the prediction is inserted before the first ball of that over commits, or it is rejected. Store `placed_after_seq` (the match's `last_seq` read under that lock) on every prediction so the guarantee can be verified from the data: the first ball of the predicted over must have `seq > placed_after_seq`.
- **Scoring** when the over completes (the 6th legal ball is written): over runs = sum of `total_runs` of every ball of that `(round, innings, over_idx)` including wides and no-balls. Bucket of runs: 0 to 5 is `0-5`, 6 to 10 is `6-10`, 11 or more is `11+`. Exact bucket: 10 points. Adjacent bucket (`0-5` and `6-10` are adjacent; `6-10` and `11+` are adjacent; `0-5` and `11+` are not): 3 points. Otherwise 0. **Over cut short by the end of an innings** (10 wickets before 6 legal balls) and **overs that never start** because the innings ended: the prediction is voided (status `void`, 0 points, no `correct` count).
- **Settlement is atomic with the ball that ends the over**: if the ball is written, the predictions for that over are settled, and vice versa. It must be idempotent (`settled_at IS NULL` guard) and must compute the over's runs from the database, not from memory, so a restart cannot change a result. Prefer one single SQL statement (data-modifying CTEs) so the write stays at one round trip; if that makes the SQL unreadable, use an explicit transaction only for over-ending balls and say why. The innings-ending ball also voids the leftover predictions of that innings, in the same atomic step.
- Statuses: `pending`, `scored`, `void`. Store `actual_runs` and `points` on settlement.

## Scope
1. **Migration `0002`**: `predictions.placed_after_seq int NOT NULL` (backfill is not needed, the table is empty in production; handle existing rows safely anyway), `status text NOT NULL DEFAULT 'pending'` with a check for the three values, `actual_runs int`. Keep migrations idempotent and the fast path working.
2. **Prediction module** (pure logic in its own file, unit tested): bucket function, scoring function, target validation given the match state, next-over and next-innings resolution. SQL in a small store module.
3. **Endpoints** (exact paths from the contract):
   - `POST /api/matches/:id/predictions {innings, over, bucket}` returns 201 `{prediction:{id, innings, over, bucket, status:"pending"}}`, with the errors above. Token required, fan or admin. Per-user rate limit of 30 per minute with 429 `RATE_LIMITED` and `Retry-After`.
   - `GET /api/matches/:id/predictions/me` (token required): the caller's latest 50 predictions with `status`, `points`, `actualRuns`.
   - `GET /api/matches/:id/prediction-window`: the currently open window (round, innings, the next unstarted over, and the over after the current innings if applicable) so the client does not compute it.
   - `GET /api/matches/:id/leaderboard?limit=` (public, default 50, max 100) returns `{leaderboard:[{rank, userId, name, points, score, correct, adjacent}]}` where `points` and `score` carry the same number; include every user with at least one prediction; sort by points descending, then by earlier last scoring time, then name; `rank` is 1-based by that order. Cache for about 1 second and invalidate on settlement. Never return emails.
4. **Settlement wiring**: the ball writer (simulator tick and admin `fire`) must call the same path so both settle. Keep `writeNextBall`'s single-statement property for ordinary balls; only over-ending balls may cost more.
5. **Realtime messages** (ephemeral: no top-level `seq`, not replayed; D17 and D36): extend the in-process bus and hub so that after each over starts the hub broadcasts `{"type":"prediction_window","matchId","round","innings","over":<next unstarted over>,"status":"open"}` and, when an over's balls start, a `locked` message for that over; and after each settlement `{"type":"leaderboard","matchId","leaderboard":[top 20]}` plus per-user results are fetched by the client with `predictions/me` (no private data on the shared channel). Ball broadcast latency must not regress; measure with `ws:load`.
6. **Web (Predict tab)**: mobile-first and accessible. Logged-out users see the leaderboard and a clear sign-in prompt using the existing auth screen. Logged-in users see the open window ("Predict over N, innings I"), three bucket options as a proper radio group (keyboard, labels, visible focus), a submit button with loading and error states (409 messages explained in plain words), their pending prediction for the window, their recent results with points, a short "how scoring works" note, and the leaderboard (top 20 plus the user's own row if outside it), updated live from the WebSocket and healed by refetching on reconnect. Announce results politely to screen readers. Empty, loading and error states. No new UI libraries.
7. **End-to-end script** `scripts/predictions-smoke.mjs <baseUrl>` (and npm script): signs up three throwaway fans, each predicts a different bucket for the next over, waits for settlement, reads `/balls` to compute the real over runs, and checks every user's points and the leaderboard against the scoring rules, then prints PASS or FAIL. Also check that a repeat prediction returns 409 and a prediction for an over that already started returns 409. Must work against a local server and the live URL.
8. **Tests** (real Postgres, no database mocks):
   - Unit: bucket boundaries (5, 6, 10, 11), scoring matrix for all nine combinations, target validation (current innings, future over, last-over rollover to the next innings, `round + 1` after innings 2, invalid numbers).
   - Concurrency: 20 parallel identical predictions produce one 201 and nineteen 409 and one row.
   - **Lock race test**: many users predicting continuously for the next over while a writer produces balls as fast as possible, repeated hundreds of times; afterwards for every prediction the first ball of its over has `seq > placed_after_seq`, and no prediction exists for an over whose first ball committed earlier.
   - Settlement: points for every outcome, extras counted, voided over at the innings end, innings-ending ball voids leftovers, idempotent re-run does not change points, atomicity (inject a failure in the settlement part and show the ball is not written either), restart in the middle of an over still scores from database sums, both the simulator path and `fire` settle.
   - Leaderboard: ordering, tie-break, `points` equals `score`, users with only pending predictions listed with 0, limit handling, cache invalidation, no private fields.
   - Endpoint contract tests for every status code and shape above; auth required; rate limit.
   - Hub: `prediction_window` and `leaderboard` messages are delivered, carry no top-level `seq`, are not replayed, and do not disturb ball ordering (re-run the handshake race test with these messages enabled).
9. **Docs**: update `docs/API_CONTRACT.md`, `ARCHITECTURE.md`, `docs/WALKTHROUGH_NOTES.md` (the lock race in your own words, why settlement is atomic, what the stored `placed_after_seq` proves), `README.md` feature status, `docs/DEVELOPMENT_LOG.md`, and `docs/proposals/` for objections.

## Out of scope
Chat (M5), any AI call (M6), push, PWA, Redis. Do not build ahead.

## Hard rules
Everything in `docs/RULES.md`. Commit frequently: one small commit per numbered step, each passing typecheck, lint and the full test suite as it exists then. Never `--no-verify`, no attribution or tool names anywhere, no secrets, nothing claimed that you did not run. Do not change the ball object or existing endpoint shapes.

## Acceptance
- typecheck, lint, test, build all pass (paste results).
- `predictions-smoke` against a local server with the real simulator: paste the output (three users, their buckets, the real over runs, points awarded, leaderboard).
- Lock race test: say how many iterations ran and paste the result.
- `ws:load` with 50 clients still passes with the new messages enabled; paste the spread numbers.
- Browser check on the dev server: sign in, predict the next over, see it pending, see the result and points after the over, see the leaderboard change live, try to predict twice and for a started over and report the messages you saw.

## Report back
1. What was implemented (files, full commit list).
2. Commands run and real results, including failures.
3. Deviations and decisions for me.
4. Not verified, risks.
5. Objections or improvements.
6. Suggested next task.
