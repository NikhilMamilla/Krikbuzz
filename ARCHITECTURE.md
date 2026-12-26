# Architecture

Last updated: 2026-12-23. Describes the code as built through the bonus milestone. Not built: a second server instance.

The three questions people ask first: [how a reconnecting fan gets missed balls](#4-websocket-protocol-and-gap-free-replay), [how invented stats are prevented](#how-invented-stats-are-prevented), [what breaks first at 100,000 fans](#11-what-breaks-first-at-100000-fans).

## 1. Shape of the system
One deployable Node.js service (REST + WebSocket + simulator + AI workers) in front of one PostgreSQL database. The React app is built to static files and served by the same service: one origin, one deploy, no CORS.

```mermaid
flowchart TB
  fan["Fan's browser<br/>React app"]
  subgraph node["One Node service (Fastify + ws)"]
    rest["REST API<br/>login, matches, scorecard,<br/>predictions, chat, ask"]
    hub["WebSocket hub<br/>one room per match,<br/>newest 2,500 balls in memory"]
    sim["Match simulator<br/>one ball every 2.5 s"]
    bus(["EventBus<br/>in this process"])
    ai["AI workers<br/>commentary, highlights"]
  end
  db[("PostgreSQL<br/>source of truth")]
  llm["AI providers over HTTP<br/>tried in order"]

  fan -- "HTTPS /api/*" --> rest
  fan <-- "WSS /ws?matchId&since" --> hub
  sim -- "1. write ball and settle predictions,<br/>one statement" --> db
  sim -- "2. after the commit" --> bus
  bus -- "3. each ball" --> hub
  rest -- "chat" --> hub
  rest --> db
  hub -- "replay older than memory" --> db
  ai -. "lines ready before the ball" .-> sim
  ai -- "late lines" --> hub
  ai --> db
  ai -.-> llm
  rest -. "moderation, choice of lookup" .-> llm
```
Principles: Postgres is the only source of truth. WebSocket is a delivery optimisation; any client rebuilds its state from REST plus `since` replay. AI is asynchronous and optional; the feed never waits on it.

## 2. Data model (PostgreSQL)
```
users        id uuid PK, email citext UNIQUE, password_hash, name, role CHECK in ('fan','admin'), created_at
matches      id text PK ('demo' | uuid), title, team_a, team_b, status, round int, innings int,
             last_seq int NOT NULL, sim_state jsonb, created_at
balls        id bigserial PK, match_id FK, seq int NOT NULL, round int, innings int, over_idx int,
             ball_in_over int, legal bool, batter, bowler,
             runs_bat int, extra_type text NULL, extra_runs int, total_runs int,
             wicket_kind text NULL, dismissed text NULL,
             inn_runs int, inn_wickets int, inn_legal_balls int,   -- cumulative AFTER this ball
             commentary text NULL, commentary_source text NULL, ts timestamptz,
             UNIQUE (match_id, seq), INDEX (match_id, round, innings, over_idx)
predictions  id, user_id FK, match_id FK, round int, innings int, over_idx int,
             bucket CHECK in ('0-5','6-10','11+'), placed_after_seq int, status CHECK in ('pending','scored','void'),
             points int NULL, actual_runs int NULL, settled_at NULL, created_at,
             UNIQUE (user_id, match_id, round, innings, over_idx), INDEX (match_id, settled_at), INDEX (match_id, user_id)
chat_messages id bigserial, match_id FK, user_id FK, body, created_at, INDEX (match_id, id)
innings_summaries match_id, round, innings, highlights jsonb, source, created_at, PRIMARY KEY (match_id, round, innings)
push_subscriptions id, user_id, endpoint UNIQUE, keys jsonb, created_at, last_wicket_at, INDEX (user_id)
```
Cumulative state is stored on each ball so replay and live messages are self-contained, clients never recompute scores, and a test can recompute everything from raw ball fields and compare. Run rate is `runs * 6 / legalBalls`.

The scorecard (`GET .../scorecard`, `scorecard.ts`) is not stored: it is counted from `balls` with the same SQL that answers "Ask the match", once per new ball, and kept in memory until the next one. A finished innings is counted once.

Retention (free database is 500 MB): balls of `demo` older than 7 days are deleted in small batches by an hourly job; chat is trimmed to the newest 2,000 messages per match by the same hourly job; innings summaries and predictions are kept. A `since` older than the retention window starts from the oldest retained ball.

## 3. How a ball travels (simulator -> database -> clients)
1. Simulator tick (drift-corrected timer, target about 2.5 s, hard ceiling under 3 s). Ball content is generated from a seeded RNG keyed by `(matchId, seq)`, so it is deterministic and testable.
2. Skip the tick if the last ball is newer than 60 percent of the tick interval (protects against two instances during a deploy overlap).
3. Compute the next ball from the cumulative state kept on the match row (`matches.sim_state`: next batters, bowler, overs per bowler, last ball time). The simulator remembers it between ticks, so a steady-state tick needs no read.
4. One statement: `WITH upd AS (UPDATE matches SET last_seq = $new, sim_state = ... WHERE id = $1 AND last_seq = $expected RETURNING id) INSERT INTO balls ... SELECT ... FROM upd`. If another writer got there first, `upd` is empty, nothing is inserted, and the writer reloads. If the ball completes an over or ends an innings, predictions are settled in the same statement (section 6).
5. Only after commit: `EventBus.publish`. The WS hub serialises the message once and writes the same string to every socket in the room.
6. Commentary is usually already attached (section 8). Otherwise a template line is stored and an AI upgrade follows as a separate `commentary` message. The writer only looks a line up in memory; it never calls a model or makes an extra query for one.

Duplicate protection: the compare-and-set on `last_seq` (the UPDATE holds the row lock) plus `UNIQUE (match_id, seq)`. One round trip per ball matters because the database is in Tokyo (D34). A failure between commit and publish is harmless because clients replay from the database.

Simulation rules: fictional teams and players; each innings is 20 overs or 10 wickets, and the second also ends on the ball that passes the target; wides and no-balls are extra deliveries (not legal); wickets only on legal balls; innings alternates 1 and 2, the `round` counter increments after innings 2, and `seq` never resets.

Cold start and sleep: the host can sleep or restart. On boot the simulator resumes from the last stored ball, with no reset and no fake backfill (a gap in `ts` simply looks like a break in play). External pingers keep the service awake (see DEPLOYMENT_GUIDE.md).

## 4. WebSocket protocol and gap-free replay
Endpoint `/ws?matchId=<id>&since=<seq>`. No auth needed to watch. Code: `apps/server/src/ws.ts` (upgrade, parameter checks, IP) and `apps/server/src/realtime/hub.ts` (rooms, replay, limits); the ring buffer, replay limiter and counters are in `realtime/ring.ts`, `limiter.ts`, `stats.ts`.

Rooms: one per match, created on the first socket. The room subscribes to the `EventBus` once, serialises each committed ball to a string once, appends that string to a ring buffer of the newest 2,500 balls, and writes the same string to every socket in the room. The ring holds more than the longest replay (2,000 balls), so even `since=0` is served from memory. A room is warmed from the database when it is created (the bus subscription comes first and balls arriving during the load are held back), so the first reconnecting fan is served from memory.

```
connect(matchId, since):                       // everything up to the first await runs in one tick
  client = {state: 'replaying', sentSeq: since, queue: []}
  register client in the room                  // live balls now go to client.queue
  lastSeq = room.lastSeq                       // newest ball the room has
  if since > lastSeq: sentSeq = lastSeq        // client ahead: nothing to replay
  send hello {lastSeq, replay: count}          // truncated + firstSeq if the gap exceeds WS_REPLAY_MAX
  replay seq in (sentSeq, lastSeq]: from the ring if it covers the range, else the database in chunks of 500
        (database replays pass through a limiter: 4 at once, bounded queue, timeout), 50 balls at a time: wait for
        the socket to drain, then for this client's turn
  drain client.queue skipping seq <= sentSeq, and switch to 'live' in the same synchronous step
live: seq == sentSeq + 1 is written directly; seq <= sentSeq is dropped; seq > sentSeq + 1 is a gap,
      so the client goes back to replaying from sentSeq
```
Registering before reading `lastSeq`, and doing both in one synchronous step, closes the race where a ball commits between the read and the subscription. `sentSeq` removes duplicates. Draining the queue and switching to live in one synchronous step closes the race at the end of the replay. The gap rule covers anything that still slips through (for example a dropped bus message).
Pacing (`realtime/pacer.ts`): all replaying clients share one queue of turns, and one turn (50 balls, sent as one network write) is granted per pass of the event loop. New connections and live balls are handled between turns, so a crowd asking for everything cannot hold up another client's hello.
Commentary upgrades are the one room message that also reaches replaying clients: the ring entry is replaced, so later replays carry the new line, and a client in the middle of a replay gets the message once it is live.
Backpressure: after each write `bufferedAmount` is checked; above `WS_MAX_BUFFERED_BYTES` the client is closed with 4408 and reconnects with its last seq, which is lossless. Heartbeat: protocol ping every 25 s, two missed pongs terminate the socket. Limits: 300 sockets per IP and 1,500 in total (close 1013). Shutdown: every socket is closed with 1012, given 500 ms to finish, then terminated, so `app.close()` always completes.
Latency: for each ball the time from the publish (which happens right after the commit) to the last socket write is recorded; `/api/health/details` reports p50, p95 and max over the last 500 balls, plus socket counts per match, balls broadcast, slow-consumer closes, refused connections, gap recoveries and replays from the ring or the database.
Multiple instances: the `EventBus` only sees balls written by its own process, so with two instances a socket on the instance that is not writing would get no live balls. The Redis seam (bonus G1) is a second `EventBus` implementation that publishes and subscribes through Redis; nothing in the hub changes.
Client side (`apps/web/src/useLiveMatch.ts`): fetch the match and the last 30 balls over HTTP, open the socket with `since = last seq`; exponential backoff with equal jitter (500 ms doubling to 15 s); balls at or below the last seq are dropped; a ball that skips ahead triggers `GET /balls?since=` until `hasMore` is false; after three failed connects it also polls every 2 s while still retrying the socket; `offline`/`online` events and a tab hidden for more than 30 s trigger a resync from the last seq. The server sends a ball every 2.5 s, so a socket that stays silent for 30 s is replaced; the chat socket is also reopened after a long time in the background. When more chat was missed than one page holds, the page starts again from the newest messages, so older ones can still be loaded. The status shown is Live, Reconnecting... or Offline.

## 5. Auth and roles
Signup creates `fan`; admin and fan test accounts are seeded at boot (credentials documented in the README, not secret). Passwords are hashed with scrypt through the async thread-pool API (N, r, p are environment settings, stored inside each hash; default N=2048, chosen by measuring on a 0.1 CPU container, and a hash made with weaker settings is upgraded at the next successful login), and concurrent hashing is limited to 2 with a queue of 200 that waits at most 25 s, then 503 `BUSY`, so a burst of signups cannot freeze the event loop. The database role, not the token claim, decides admin access. Bearer tokens are signed JWTs (HS256) carrying the role; admin routes also re-check the role in the database. Role checks live in one `requireRole()` preHandler.
The WebSocket and read endpoints need no token, so the live feed is independent of hashing cost.
Per-IP limits (login, Ask, sockets) count by the address the proxy saw (`clientIp.ts`): `CF-Connecting-IP`, else the last entry of `X-Forwarded-For`. The first entries come from the client, who could change them on every request.
Every answer carries a content security policy, `nosniff`, a ban on framing, a referrer policy and HSTS. The policy allows the one inline script of the page (it sets the theme before the first paint) by its hash, read from the built page at start.

## 6. Predictions and scoring
- Target: an unstarted over of the current innings (or over 0 of the next innings during the last over). Anything started is locked.
- Lock: `placePrediction` opens a transaction, runs `SELECT ... FROM matches FOR SHARE`, resolves the target from the locked row, then runs `INSERT ... WHERE NOT EXISTS (a ball of that over) ON CONFLICT DO NOTHING` as a separate statement (so it sees a fresh snapshot after the lock wait). The ball writer's `UPDATE matches` takes the row exclusively, so the two exclude each other: a prediction commits before the over's first ball, or it is rejected. Predictors share the lock and do not block each other.
- `placed_after_seq` stores the last seq seen under the lock. The first ball of the predicted over must have a higher seq; the lock race test checks it for every accepted row.
- One per user per over: unique constraint (not read-then-insert); the duplicate returns 409 and the first is kept.
- Settlement: inside the ball's own statement (data-modifying CTEs), so a ball and the settlement of its over commit together or not at all. Over runs are summed from stored balls plus the ball being written. `settled_at IS NULL` makes it idempotent. Exact bucket 10, adjacent 3, else 0; extras count; an over cut short or never bowled is `void`.
- Leaderboard: `SUM(points)` per user, cached about 1 s, dropped on settlement; the top 20 is pushed to rooms as an ephemeral message.
- Window and leaderboard announcements are ephemeral room messages (section 4): written to live sockets only, never part of the ball sequence or replay.

## 7. Chat
HTTP `POST` to send, WS to receive, HTTP `GET` for history. Pipeline: token -> body check (400, not counted) -> rate limit (rolling 5 per 10 s per user, in memory, checked and recorded with no `await` in between so simultaneous requests cannot share the last slot; blocked attempts count too, D42) -> match exists -> rules -> model -> insert (the author name comes back from the same statement) -> ephemeral `chat` room message (no `seq`, never replayed; clients refetch history on reconnect).
Moderation is two-stage: deterministic rules first (slurs, threats, harassment, spam patterns) so obvious abuse is blocked with 422 even when every AI provider is down; then an LLM classifier for text that is not trivially harmless, with 1.5 s in all (up to 1.4 s per provider) and a strict `{"blocked": bool}` answer. The user text travels as one escaped JSON string in its own user message; any other answer, a timeout or no provider means the message is allowed and counted as skipped (D43). Identical text is answered from a small in-memory cache (real verdicts only).

## 8. AI

### How invented stats are prevented
One rule for all of it: **SQL computes every number. A model never adds, counts or remembers one.** What a model may do depends on what a wrong word would cost.

| Feature | What the model may do | What stops a wrong number |
|---|---|---|
| Ask the match | Pick one lookup from a fixed list, or say "unsupported". Never writes the answer | `parseRoute` checks the choice; `runQuery` computes it in SQL and our code writes the sentence |
| Commentary | Write one line from the fields of that one ball | `validateLine` compares names, runs, wicket and boundary claims with the ball. A failed line is replaced by our template |
| Innings highlights | Reword three sentences we computed | `validateHighlight` wants every number still next to the thing it counts. Otherwise our sentence is used |
| Chat moderation | Answer blocked or not blocked | It never writes text that anyone sees |

A question the data cannot answer (another competition, a career, a forecast) gets a fixed refusal: `offScope` decides that in code for the known kinds, and anything the model cannot map to a lookup is refused too. The weak spot is commentary: the check for invented details is a word list, so an invented detail in words not on the list could pass. It could not carry a wrong run count, name or wicket past the checks we know of.

### How it is built
All LLM calls go through one OpenAI-compatible client (`apps/server/src/llm/client.ts`) with a provider chain (Google AI Studio, then NVIDIA, then OpenRouter free models), an overall deadline per call, a timeout per provider, failover to the next provider on any failure (no same-provider retry), a circuit breaker per provider and feature (3 failures open it for 30 s, then one probe) and daily request budgets (UTC day, in memory): one share per feature (commentary, ask, moderation, summary) and provider, so commentary can never use up what moderation and Ask need (D44). Model IDs and keys come from environment variables; model IDs are chosen with `npm run llm:check`, which lists what each key can call and tries the configured one. The breaker is per feature because the features allow very different times: moderation gives up after about 2 s, a commentary batch may take 15 s, so moderation timeouts say nothing about whether commentary would work. A 429 is different: the quota belongs to the model, so it pauses that model for every feature (60 s, doubling to 1 h, or what `Retry-After` says).

**Commentary** (never blocks the feed, written from ball data only):
- A planner works out the upcoming balls with the same pure seeded rules the simulator uses. One LLM call returns lines for about 24 balls as JSON (`COMMENTARY_BATCH`), each line written from that ball's own fields only: about 60 calls per viewed hour instead of 240 with six balls per call (D44).
- The line is attached when the ball is emitted if ready; otherwise the ball carries a template line and an AI upgrade follows as a `commentary` message.
- Every line is checked against its own ball (`commentary/validate.ts`): names, numbers, wicket, boundary and extra claims, invented details. A bad line keeps the template; the rest of the batch is used. A planned line is attached only if every fact of the written ball equals the ball it was planned for.
- The LLM is called only while someone is watching (a WS client or API read within the last few minutes); otherwise balls get template lines. When a viewer arrives after idle, the latest balls are upgraded to AI lines. This is stated openly in the README.

**Ask the match** (D45): the model never writes an answer. Common questions are recognised by strict full-question patterns; for the rest the model returns JSON naming one query from a fixed typed list plus its parameters, or `unsupported`. The server validates that choice (known query, names that exist in this match), SQL computes the values from the stored balls, and the server writes the sentence and the evidence. Other competitions, years, career figures, opinions and forecasts get a fixed refusal from a rule check, whatever the model says. This replaces the first design (a snapshot for the model and a check that every number in its answer appears in the snapshot), which could not catch a real number attached to the wrong player.

**Innings summary (G2)**: on innings end, off the ball path, three highlights are computed from the Ask queries (top scorer, best bowling, most expensive over) and written as sentences by the server. The LLM only rewords them, and only while someone is watching. A rewording is used when it passes the commentary name and shape checks and each number is still directly attached to what it counts ("92 runs", "53 balls"), with no other number in the line. Stored in `innings_summaries` once (primary key) and pushed over WS. After every ball the service asks in memory whether the last finished innings has a row, so an innings end, a restart and a database error are all handled the same way.

## 8b. Bonus features
**Wicket notifications** (`apps/server/src/push/`): `PushService.onBall` runs after the commit, next to the other after-ball work. It returns at once unless the ball is a wicket, and nothing waits for what it starts, so a push service that hangs cannot delay a ball. It uses the main pool, never the writer's. One `UPDATE ... SET last_wicket_at = now() WHERE` (60 s have passed) `RETURNING` claims the subscriptions that are due, so nobody gets two within a minute, even with two processes during a deploy. Then five messages at a time, 5 s each; 404 or 410 deletes the subscription; other failures are counted and not repeated. The endpoint of a subscription is an address the client chooses, so `target.ts` accepts only https addresses of the four browser push services: otherwise anybody with an account could make this server call any machine. A user keeps the 10 newest browsers. Without a working key pair the feature is off and the page hides it.

**Offline** (`apps/web/sw.js`, `savedCard.ts`): the page always comes from the network when there is one, so a deploy shows on the next load; the copy is used only when the request fails. Scripts and icons come from a cache named after the contents of the build, and a new build deletes the older ones. An install is all or nothing: if a deploy is half way and the page and scripts do not match, nothing is stored and the browser tries again later. The worker ignores `/api` and `/ws`, so no login, chat or prediction is ever stored by it. The last scorecard is kept by the page in local storage with its time.

**Themes** (`apps/web/src/index.css`, `theme.ts`, `ThemeSwitch.tsx`): every colour is a CSS variable with a light and a dark value, and components use only their names. The first visit follows the device; a choice is kept in local storage. `theme.test.ts` refuses a fixed colour in a component and computes the contrast of the text and background pairs in both themes.

**Address** (`route.ts`): the open tab is in the address (`#chat`, `#chat/login`), so a refresh, Back and a shared link keep the screen.

**Voice** (`voice.ts`, `useVoice.ts`): speech to text and back happen in the browser. The server gets the same text question as from the keyboard.

## 9. Failure modes
| Failure | Behaviour |
|---|---|
| All LLM providers down or over quota | Template commentary, rules-only moderation, Ask still answers common questions and returns 503 `AI_UNAVAILABLE` for unusual ones, feed unaffected |
| Host sleeps or restarts | Simulator resumes from the database; clients reconnect and replay |
| Database blip during a tick | Transaction rolls back and the tick retries; seq assigned inside the transaction, so no gaps |
| Slow WebSocket client | Closed with 4408, replays on reconnect |
| Reconnect storm after a restart | Replays come from the ring buffer (2,500 balls, more than the longest replay of 2,000), 50 balls per turn so that new sockets get their hello in between; database replays are limited to 4 at once with a bounded queue, the rest are told 1013 and retry with jitter |
| Two instances overlapping at deploy | Row lock plus the minimum-interval check; cadence may briefly double, ordering stays strict |
| Push service down or slow | Counted in the health details; no ball waits, no retry |
| No network in the browser | The app opens from its cache and shows the last scorecard, marked offline with its time; it asks again every 15 s |
| Duplicate prediction click or retry | Unique constraint, deterministic 409 |

## 10. Trade-offs
- One service instead of microservices: fewer failure points and an easier walkthrough, at the cost of fan-out ceiling (section 11).
- Postgres row locks instead of an in-memory queue: slower per tick but makes ordering and prediction locking provable.
- Template-first commentary with batched AI: honest degradation under free-tier limits instead of failing the feed.
- Rolling retention: bounded database size on a free plan at the price of losing ball history older than 7 days.
- Server-written answers instead of model-written ones: some unusual questions are refused, but no answer can hold an invented number.
- Moderation lets a message through when the model is too slow: chat stays quick, at the price of relying on the rules alone in those moments.
- Redis fan-out (G1) is designed for (EventBus interface) but not deployed, because the free host cannot run two instances.

## 11. What breaks first at 100,000 fans
On today's deployment the answer is dull: our own limit. `WS_MAX_TOTAL` refuses socket number 1,501 with close code 1013, because the free host has a fraction of a CPU and 512 MB of memory. The measured load is 50 clients; everything below is reasoning, not a measurement.

With that limit lifted and a normal server, this is the order in which things break, and so the order in which we would fix them.

1. **One process writing to every socket.** A ball is about half a kilobyte. 100,000 sockets every 2.5 s is 40,000 writes and about 20 MB a second from a single thread, and the last fan waits for all the others. The ball would miss the one-second target long before the database notices anything.
   *Fix:* many socket servers behind a load balancer, each serving its own fans, and Redis pub/sub to hand every ball to all of them. The `EventBus` interface (`sim/eventBus.ts`) is the place where Redis plugs in; the hub does not change. The simulator moves to a process of its own.
2. **Everybody reconnecting at once**, after a deploy or a network fault. Each server keeps the newest 2,500 balls in memory, more than the longest replay (2,000), but a restarted server starts by loading them again, and a range that is not in memory goes to Postgres, four replays at a time. The rest are told to try later.
   *Fix:* keep the recent balls in Redis so that every server has them, restart servers a few at a time, and read old balls from a replica. The spread-out retry in the browser is already there.
3. **Predictions.** All fans have the same 15 seconds. 100,000 predictions in one over is about 6,700 inserts a second through five connections, each one locking the match row for a moment, so the ball writer has to wait its turn.
   *Fix:* accept predictions into a queue with the time of arrival, write them in batches, and keep the ranking in a Redis sorted set in place of a `SUM` over all predictions.
4. **Page reads**: match list, scorecard, first 30 balls. They are the same for every fan.
   *Fix:* a CDN or shared cache for a second or two, keyed by the newest ball. The scorecard is already computed only once per ball on each server.
5. **Chat.** Every message goes to every fan, so ten messages a second is a million deliveries a second.
   *Fix:* split fans into smaller chat rooms, or show each fan a sample. The rate limit moves to Redis, since it is counted per server today.
6. **Login.** Two password hashes at a time is right for the free host and far too few for a crowd.
   *Fix:* more CPU, or a separate login service. Watching needs no login, so the match keeps running.

What does not grow with the crowd: writing balls (one every 2.5 s) and AI commentary (written per ball, not per fan). "Ask the match" does grow, but common questions never reach a model.

## 12. What each milestone added
Notes kept from the build, oldest first. Where one of them disagrees with the sections above, the sections above are right.

### M0
- Monorepo: `packages/shared` (zod schemas, paths, close codes), `apps/server` (Fastify), `apps/web` (React shell). Server build output is CommonJS; the shared package is compiled to `dist` and linked through npm workspaces.
- Schema: `apps/server/migrations/0001_initial_schema.sql`, applied by a small runner (`src/db/migrate.ts`): files in name order, one transaction each, tracked in `schema_migrations`, serialised by a Postgres advisory lock so two booting instances cannot race. It adds integrity checks beyond section 2 (see `docs/proposals/M0-review.md`).
- `buildApp(config)` returns a Fastify instance without listening. `GET /api/health` never touches the database (host health check); `GET /api/health/details` does, with a 2 s timeout, and reports `degraded` instead of failing.
- `/ws` is a raw `ws` server in `noServer` mode attached to Fastify's HTTP server through the `upgrade` event. M0 validates `matchId` and `since` (close 4400) and sends `hello`. Open sockets are terminated in a `preClose` hook so shutdown cannot hang on them.
- The built SPA is served with history fallback; `/api` and `/ws` paths always get a JSON 404.
- SIGTERM and SIGINT call `app.close()` (HTTP, WebSocket sockets, pool) with a 10 s hard stop.

### M1
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`, and the guarded stub `POST /api/matches/:id/simulate` (401 / 403 / 501).
- Auth layer: `app.requireAuth` and `app.requireRole(role)` preHandlers; every error leaves as `{error, code}` through one error handler.
- In-memory rate limits on signup and login, 16 KB body limit on auth routes, `TRUST_PROXY` for the client IP behind Render, log redaction of the Authorization header and password fields.
- Public test accounts seeded in the background after the server is listening (`src/boot.ts`), so `/api/health` answers before seeding finishes; a seed failure is logged and does not stop the server. The password is only reset when the configured one changes.
- Web: one login/signup screen, session restored from `/api/auth/me`, name and log out in the header.

### M2
- Rules engine `apps/server/src/sim/rules.ts`: pure functions from (state before, delivery) to (ball, state after). Wides and no-balls are not legal balls; byes and leg-byes are; wickets only on legal balls; strike rotates on odd runs run and at the end of an over; five bowlers rotate by over (never twice running, four overs each); an innings ends at 20 overs or 10 wickets, the second one also when the target is reached (kept as `target` in the innings state, so no column was needed; a second innings that began before this existed has none and is played out), and the next ball starts the next innings, with `round` increasing after innings 2 and `seq` never resetting. Shared formulas (overs string, run rate) live in `packages/shared/src/scoring.ts`.
- Outcomes come from a seeded generator keyed by `(matchId, seq)`; template commentary is built from one ball's own fields.
- `Simulator` (one per match) with a drift-corrected loop, overlap skip, resume without catch-up bursts, error backoff and graceful stop; `SimulatorManager` starts the demo match at boot when `SIM_ENABLED` and runs the hourly retention job (balls older than 7 days, batched, advisory lock, newest ball never deleted).
- `EventBus` (in memory) is the seam for the realtime hub (M3) and later for Redis.
- `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=` (5,000 per call, `hasMore`, `nextSince`), real `POST /api/matches/:id/simulate`.
- `/api/health/details` reports database latency, uptime and the simulator state.
- Invariant checker `checkInvariants` (shared package) used by tests, and by `npm run check:invariants -- <baseUrl> [matchId]` against a running server.
- Web: Live tab with scoreboard, current over strip and ball-by-ball feed, polling `GET /balls?since=` every 2 s (10 s when the page is visible but not focused, paused when hidden).

### M3
- WebSocket hub (section 4): rooms, serialise-once fan-out, ring buffer, handshake with `since` replay (ring or database), gap recovery, replay cap with `truncated`, replay concurrency limit, slow-consumer close 4408, ping/pong liveness, per-IP and global limits (1013), shutdown with 1012.
- `/api/health/details` has a `realtime` block with real counters and broadcast latency.
- `npm run ws:load -- <baseUrl> [--clients 50] [--seconds 60]` and `npm run ws:chaos -- <baseUrl> [--seconds 120]`.
- Web: the Live tab is driven by the socket, with reconnect, healing, polling fallback and a Live / Reconnecting... / Offline indicator.

### M4
- Migration 0002: `placed_after_seq`, `status`, `actual_runs`, an index for the per-user list.
- Shared pure rules (`packages/shared/src/predictions.ts`): buckets, scoring, target resolution, window.
- Server: `predictions/store.ts` (place, list, window), `predictions/leaderboard.ts` (cache), `predictions/announce.ts` (messages after a ball), settlement CTEs in `sim/ballStore.ts`, routes in `routes/predictions.ts`.
- Web: the Predict tab with its own live-only socket (`roomSocket.ts`); on connect it refetches over HTTP, so a missed message cannot leave it stale.
- `npm run predictions:smoke -- <baseUrl>` exercises three fans end to end against any server.
- Limit: the event bus is in-process, so announcements, like balls, come only from the instance running the simulator.

### M5
- Ball writer protection (D41): placing a prediction is one call to the `place_prediction` database function (migration 0003; target resolution in SQL, checked against the TypeScript rules over 28,800 combinations), and the simulator writes through its own pool (`DB_WRITER_POOL_MAX`, default 2) while requests use the main pool (`DB_POOL_MAX`, default 5): 7 per instance, 14 for two overlapping instances, inside the 15-client pooler limit. Retention keeps using the main pool because it holds a connection while deleting.
- `/api/health/details` shows `pools`, `llm` and `moderation` counters.
- LLM client and `npm run llm:check` (section 8).
- Chat (section 7): `chat/rules.ts`, `chat/llmModeration.ts`, `chat/store.ts`, `routes/chat.ts`; chat trim in `sim/retention.ts`.
- Web: the Chat tab (`ChatTab.tsx`, `useChat.ts`, helpers in `chat.ts`) on the same live-only room socket as the Predict tab.
- Scripts: `npm run chat:smoke -- <baseUrl>`, `npm run ws:load -- <baseUrl> --chat-users N`, `npm run burst:predictions` and `npm run latency:proxy` (the Part A measurement).
- Limits: rate limit, LLM budget and verdict cache are in memory per instance; the event bus is in-process, so chat posted to one instance reaches only sockets on that instance.

### M6
- LLM client: a budget share, breaker and counters per provider and feature; a shared pause per model after a 429; optional commentary model per provider.
- Commentary (section 8): `commentary/plan.ts` (upcoming balls), `prompt.ts`, `validate.ts`, `service.ts` (who watches, batches, late upgrades); `lineFor` in the ball writer; `setCommentary` in the ring.
- Ask the match: `ask/facts.ts` (SQL), `query.ts` (the fixed list), `patterns.ts`, `router.ts` (off-scope check, model prompt, strict parsing), `answer.ts` (sentences and evidence), `service.ts`, `routes/ask.ts`; the Ask tab.
- Innings summary: `summary/highlights.ts`, `summary/service.ts`, `GET .../summaries`, a card in the Live tab.
- `npm run ask:smoke -- <baseUrl>` checks answers against `GET .../balls`, refusals and the share of AI lines.
- Limits: planned lines, budgets and the remembered question routes are in memory per instance; the simulator is seeded, so planning ahead works here but could not with a real match, where every line would arrive as a late upgrade.

### M7
- `GET /api/matches/:id/scorecard` (`scorecard.ts`) and the Scorecard tab.
- Web: one live connection owned by `App.tsx` (`useLiveMatch.ts`), so the score bar stays on every screen; login is a screen of its own with the public test logins; shared loading, error-with-retry and login blocks in `ui.tsx`.
- States: a sleeping host (502, 503 or 504 without our own error code) counts as "waking up" and is retried; a rejected token ends the session with a notice; a socket that opens but never says hello counts as a failed connect after 10 s.
- Screen readers hear wickets, boundaries and ends of overs only (`announcement` in `live.ts`), not every ball.
- `test/contract.test.ts`: every endpoint of the problem statement in one file.
