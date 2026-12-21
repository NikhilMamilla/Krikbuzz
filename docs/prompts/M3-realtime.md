# M3: Realtime fan-out and reconnect replay (prompt for the implementation engineer)

## Context
M2 is accepted and the simulator writes one correctly sequenced ball roughly every 2.5 s. Read `docs/RULES.md` first (binding), then `ARCHITECTURE.md` (WS handoff algorithm, failure modes, "what breaks first"), `docs/API_CONTRACT.md` (WebSocket messages), `docs/DECISION_LOG.md` (D16, D17, D34), `docs/REQUIREMENTS_CHECKLIST.md` (M3.x), `docs/TESTING_STRATEGY.md`, `docs/proposals/M2-review.md` and the M2 code (`ballStore.ts`, `simulator.ts`, `eventBus.ts`, `ws.ts`).

This is the 20-point area. The evaluator's test: 50 clients connect to the live link and every ball must reach every client within 1 second, then a client reconnects with its last seq and must receive every missed ball in order before live ones. The walkthrough will ask how a reconnecting fan gets the balls it missed and what breaks first at 100,000 fans, so every part of this must be simple enough to explain from memory.

Facts that shape the design: one Render free instance (0.1 CPU, 512 MB, sleeps without traffic), Supabase in Tokyo (about 70 ms per query), balls stored for up to 7 days (about 35,000 a day), so a client connecting with `since=0` could ask for a very large replay.

First action: `git status`; commit any pending documentation changes with a clear message.

## Scope
0. **Cadence report in the invariant checker** (small, first): extend `check:invariants` to also report the gaps between consecutive ball timestamps in the window it reads (min, median, p95, max, and how many gaps exceed 3 s). It must be usable against the live URL. Commit separately.
1. **WebSocket hub** on the existing `/ws` upgrade handler, replacing the M0 `hello` stub:
   - Parameters: `matchId` (required) and `since` (optional non-negative integer). Close 4400 for missing or invalid parameters, 4404 for an unknown match. No token is needed to watch. Ignore any messages the client sends (do not crash on them); cap the incoming message size small.
   - Rooms per match. The hub subscribes to the `EventBus` once per match, **serialises each ball to a string once**, and writes that same string to every socket in the room. No per-socket JSON work, no per-socket database work on the live path.
   - First message after connect: `{"type":"hello","matchId":"...","lastSeq":<n>,"serverTime":"ISO","replay":<count of balls that will be replayed>}`. Only `ball` messages carry a top-level `seq` (D17); never put `seq` on hello or any other message type.
   - Every ball is sent as the full ball object with `"type":"ball"` and its integer `seq`, exactly the shape of the balls endpoint.
2. **Handshake and replay algorithm** (implement exactly, this is the heart of M3):
   1. Validate; register the socket in the room in a "buffering" state so live balls arriving during replay are queued for that socket, not dropped.
   2. Replay balls with `seq > since` ascending: from an in-memory **ring buffer** of the most recent balls (default 500, fed by the EventBus) when the requested range is fully inside it, otherwise from the database in chunks of 500 rows. Track `sentSeq`. Do not hold the whole replay in memory; send chunk by chunk and respect socket backpressure while doing so.
   3. Drain the queued live balls, skipping anything with `seq <= sentSeq`, and switch the socket to live mode.
   4. If a live ball ever arrives with `seq > sentSeq + 1` (a gap), put that socket back into replay from `sentSeq` instead of sending out of order. The order and no-duplicates guarantee is per socket.
   - If `since` is omitted, start live only (no replay) after the hello; the client can fetch recent history over HTTP.
   - **Replay cap**: if the gap `lastSeq - since` exceeds a configurable `WS_REPLAY_MAX` (default 2000 balls, about 80 minutes), replay only the most recent `WS_REPLAY_MAX` balls and say so in the hello (`"truncated": true, "firstSeq": <n>`), because replaying tens of thousands of balls on 0.1 CPU would stall the feed for everyone. Document this clearly; the full history stays available over `GET /api/matches/:id/balls?since=` with pagination.
   - **Replay concurrency limit**: at most a small number of database-backed replays run at once (default 4); others wait in a queue, with a bounded queue and a timeout. A reconnect storm after a deploy must not overwhelm the database.
3. **Backpressure and liveness**:
   - If a socket's `bufferedAmount` exceeds a configurable limit (default 256 KB) close it with 4408; it will reconnect and replay, so nothing is lost.
   - Protocol-level ping every 25 s; terminate sockets that miss two pongs. Make sure idle sockets stay alive through Render's proxy.
   - Limits: maximum sockets per client IP (default 300, remembering one evaluator machine opens many) and a global maximum (default 1500). Refuse beyond that with a proper close code, never crash.
   - On SIGTERM close sockets with code 1012 (service restart) so clients reconnect at once; make sure shutdown still completes (the M0 `preClose` lesson).
4. **Latency and health reporting**: record, per ball, the time from commit (simulator write returned) to the last socket write in the room, and keep rolling stats (p50, p95, max). Add to `/api/health/details`: connected sockets (total and per match), balls broadcast, slow-consumer closes, replays served from the ring versus the database, and the broadcast latency stats. Keep it cheap.
5. **Load and chaos scripts** (Node, existing `ws` dependency only, no new dependency):
   - `npm run ws:load -- <baseUrl> [--clients 50] [--seconds 60]`: connect N clients to `demo`, record each ball's arrival time at each client, and report per ball the spread between the first and last client to receive it, the delay from the ball's own timestamp to arrival (note that this includes clock difference when not local; also report the spread, which does not), p50, p95 and max, any client that missed or duplicated or reordered a seq, and a PASS or FAIL against a 1 s threshold on the spread and on the delay when run locally. Never print tokens.
   - `npm run ws:chaos -- <baseUrl> [--seconds 120]`: many clients that disconnect at random moments and reconnect with their last seq (and some with a deliberately old `since`), verifying that every client's final sequence is contiguous, strictly increasing and complete, with no duplicate and no gap.
   - Both run against a local server and against the live URL.
6. **Web client**: replace polling with the WebSocket:
   - On load: fetch the current match state and the last ~30 balls over HTTP, then open the socket with `since=<last seq>`.
   - A small reconnecting client with exponential backoff plus jitter, tracking the last seq, deduplicating, and refusing to apply a ball out of order (fall back to `GET /balls?since=` to heal). If the socket cannot connect after several attempts, fall back to the M2 polling and keep retrying the socket.
   - Visible connection status ("Live", "Reconnecting...", "Offline") that is announced politely to screen readers, and does not shift the layout. Handle the browser going offline and online, and the tab being hidden for a long time (resync from the last seq on return).
   - Scoreboard, over strip and feed all update from the same state. Keep the loading, empty and error states from M2.
7. **Tests** (real Postgres, no database mocks):
   - Hub unit tests: serialise-once (same string instance for all sockets), ordering, room isolation, unsubscribe on close.
   - **Handshake race test**: a publisher emitting balls as fast as possible while clients connect and reconnect with random `since`; repeat at least 1,000 iterations; every client sees a contiguous ascending sequence with no duplicate and no gap, and no ball is lost between replay and live.
   - Gap fallback test; replay from the ring and from the database give identical results; replay cap and `truncated` hello; replay concurrency limit and queue timeout; slow consumer closed with 4408 while others are unaffected; ping and dead socket termination; per-IP and global limits; bad parameters (4400, 4404); shutdown closes with 1012 and completes; `since` greater than the last seq (client ahead of the server after a database reset) gets a sensible hello and live balls.
   - An end-to-end test with a real server, the real simulator on a fast tick, and 50 clients: all contiguous, spread under 1 s.
8. **Docs**: update `docs/API_CONTRACT.md` (hello fields, close codes, replay cap), `ARCHITECTURE.md`, `docs/WALKTHROUGH_NOTES.md` (the reconnect algorithm in your own words, the race it prevents, what breaks first at 100,000 fans with the ring buffer and the `EventBus` seam), `README.md` feature status, `docs/DEVELOPMENT_LOG.md`, and `docs/proposals/` for objections.

## Out of scope
Predictions (M4), chat (M5), AI (M6), Redis, push notifications, PWA. Do not build ahead.

## Hard rules
Everything in `docs/RULES.md`. Commit frequently: one small commit per numbered step, each passing typecheck, lint and the tests that exist then. Never `--no-verify`, no attribution or tool names anywhere, no secrets, nothing claimed that you did not run. Do not change the ball object, the endpoint paths or the `type`/`seq` rules.

## Acceptance
- typecheck, lint, test, build all pass (paste results).
- `ws:load` with 50 clients for 60 s against a local server: paste the report (spread p50, p95 and max; zero missed, duplicated or reordered).
- `ws:chaos` for 120 s: paste the report; zero gaps or duplicates.
- The 1,000-iteration handshake race test passes; say how many iterations ran.
- Browser check on the dev server: scoreboard updates over the socket; kill the server and restart it, the page shows Reconnecting then recovers with no missing balls (compare the feed against `GET /balls`); go offline and online in the browser; report what you saw.
- `/api/health/details` shows the new fields with real numbers.

## Report back
1. What was implemented (files, full commit list).
2. Commands run and real results, including failures.
3. Deviations and decisions for me.
4. Not verified, risks.
5. Objections or improvements.
6. Suggested next task.
