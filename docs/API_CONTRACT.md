# API Contract

Last updated: 2026-12-23. Source: the official problem statement (stored in the AccioJob project as `problem-statement.md`).

Rule from the submission checklist: **required endpoints and names stay exactly as written.** Everything not named in the statement is our own design and marked OURS. Single source of truth in code: zod schemas in `packages/shared`; contract tests exercise every endpoint below.

## Required by the statement (exact)
| Method and path | Body / query | Success shape |
|---|---|---|
| GET `/api/health` | | `{ "status": "ok" }` (exactly; richer detail lives at `/api/health/details`, OURS) |
| POST `/api/auth/signup` | `{email, password, name}` | `{ "token": "...", "user": {...} }` |
| POST `/api/auth/login` | `{email, password}` | `{ "token": "...", "user": {...} }` |
| GET `/api/matches` | | list of matches, includes id `demo` |
| GET `/api/matches/:id/balls?since=<seq>` | `since` integer | `{ "balls": [...] }`, every ball with `seq > since`, ascending |
| WS `/ws?matchId=<id>&since=<seq>` | | every ball is a JSON message with `"type":"ball"` and an increasing integer `"seq"` |
| POST `/api/matches/:id/predictions` | `{innings, over, bucket}`, bucket is `0-5`, `6-10` or `11+` | see below |
| GET `/api/matches/:id/leaderboard` | | see below |
| POST `/api/matches/:id/chat` | `{text}` | see below |
| POST `/api/matches/:id/ask` | `{question}` | `{ "answer": "..." }` |
| POST `/api/matches/:id/simulate` | admin only | see below |

Auth: `Authorization: Bearer <token>`. Roles `fan` and `admin`, enforced on the server.

## Conventions (OURS)
- Errors: `{ "error": "<human message>", "code": "<MACHINE_CODE>" }`.
- Error codes in use (M1): `VALIDATION_ERROR` 400, `BAD_REQUEST` 400 (malformed JSON), `UNAUTHORIZED` 401, `INVALID_CREDENTIALS` 401, `FORBIDDEN` 403, `EMAIL_TAKEN` 409, `PAYLOAD_TOO_LARGE` 413, `RATE_LIMITED` 429 (with `Retry-After`), `NOT_IMPLEMENTED` 501, `BUSY` 503 (password hashing saturated, with `Retry-After`), `NOT_FOUND` 404, `MATCH_NOT_FOUND` 404, `DEMO_ALWAYS_LIVE` 409, `INTERNAL_ERROR` 500.
- Status codes: 400 malformed or invalid input, 401 missing/invalid token or bad credentials, 403 wrong role, 404 unknown match, 409 conflict (duplicate email, duplicate prediction, locked prediction), 422 blocked chat content, 429 chat rate limit (with `Retry-After`). Creation endpoints return 201, reads and actions 200. Statement does not fix these, so tests are assumed tolerant of 200/201.
- `user` object: `{ id, email, name, role }`. Passwords and hashes never returned.
- Auth input rules (shared zod schemas): email trimmed, lower-cased, valid, at most 254 characters; password 8 to 128 characters (login only requires non-empty, up to 128); name trimmed, 1 to 60 characters, at least one of them visible (chat messages too). Unknown body fields (such as `role`) are ignored. Auth bodies are limited to 16 KB.
- Signup and login are rate limited in memory: 600 attempts per minute per IP (both endpoints together; one evaluator IP creates many users) and 20 failed logins per minute per email (unknown emails count too), both answering 429 `RATE_LIMITED` with `Retry-After`. Behind a proxy set `TRUST_PROXY=true`: the address is then `CF-Connecting-IP`, else the last entry of `X-Forwarded-For`; earlier entries are written by the client and are not used.
- `GET /api/auth/me` (OURS, token required) returns 200 `{ "user": {...} }` with the role read from the database; 401 if the token is bad or its user no longer exists.
- Login failures (unknown email or wrong password) are indistinguishable: 401 `INVALID_CREDENTIALS`, message `Invalid email or password`.
- Signup always creates `fan`. Admin and fan test logins are seeded at boot and listed in the README.
- Read endpoints (matches, balls, leaderboard, WS) work without a token so the 50-client test does not depend on password hashing. Predictions and chat require a token. Ask accepts an optional token and is rate-limited per IP or user.
- Timestamps ISO-8601 UTC.

## Matches
`GET /api/matches` returns `{ "matches": [ {id, title, teamA, teamB, status, innings, round, score, lastSeq} ] }`. (Wrapper key is an assumption: statement does not show the shape.)
`GET /api/matches/:id` (OURS) returns the match with the live scoreboard: `{ id, title, teamA, teamB, status, innings, round, score:{runs,wickets,legalBalls,overs,runRate}, lastSeq, firstSeq }`. `innings`, `round` and `score` describe the last ball bowled. Unknown id: 404 `MATCH_NOT_FOUND`.
Seeded matches: `demo` (always live, loops forever) and optionally one extra scheduled match that an admin can start through `/simulate`.

## Ball object (REST `balls[]` and WS message)
```json
{
  "type": "ball", "seq": 123, "matchId": "demo", "round": 5,
  "innings": 1, "over": 4, "ball": 3, "legal": true,
  "batter": "string", "bowler": "string",
  "runsBat": 4, "extra": {"type": null, "runs": 0}, "totalRuns": 4,
  "wicket": null,
  "score": {"runs": 45, "wickets": 2, "legalBalls": 27, "overs": "4.3", "runRate": 10.0},
  "commentary": {"text": "string", "source": "ai"},
  "ts": "2026-12-21T07:00:00.000Z"
}
```
Rules: `over` is the zero-based index of the over being bowled; `ball` is the number of legal balls bowled in that over after this delivery (0 to 6). `extra.type` is `wide`, `no_ball`, `bye`, `leg_bye` or null. Wide and no-ball are not legal; byes and leg-byes are legal. Wicket is `{kind, player}` or null (never on a wide). `runRate = round(runs * 6 / legalBalls, 2)`, 0 when no legal balls. `overs = floor(legalBalls / 6) + "." + legalBalls % 6`. `commentary` is null only until generated; `source` is `template` or `ai`. `innings` alternates 1, 2, 1, 2 and `round` increments after each pair, so the demo looks like an endless series of two-innings matches while `seq` keeps increasing forever.
`GET .../balls` returns at most 5,000 balls per call (`{ balls, hasMore, nextSince }`, OURS; `nextSince` is the last returned seq, or `since` when none; `since` must be a non-negative integer, otherwise 400 `VALIDATION_ERROR`; unknown match 404 `MATCH_NOT_FOUND`) and older-than-retention `since` values start from the oldest retained ball.

## WebSocket
- `/ws?matchId=<id>&since=<seq>`. No token. Bad parameters (`matchId` missing or not `[A-Za-z0-9_-]{1,64}`, `since` not a non-negative integer written as digits only): close 4400. Unknown match: close 4404. `since` omitted: live only. Messages from the client are ignored (and a message over 1 KB closes that socket with 1009).
- Only `ball` messages carry a top-level integer `seq`, so a client that checks ordering on every message with `seq` is never confused. Every ball is sent as the full ball object above, with `"type":"ball"`.
- First message after connecting, always (OURS):
```
{"type":"hello","matchId":"demo","lastSeq":120,"serverTime":"2026-12-21T07:00:00.000Z","replay":4}
{"type":"hello","matchId":"demo","lastSeq":9000,"serverTime":"...","replay":2000,"truncated":true,"firstSeq":7001}
```
`lastSeq` is the newest committed ball when the socket was admitted (0 when none). `replay` is how many `ball` messages follow before live ones. `truncated` and `firstSeq` appear only when the gap was larger than the replay cap (`WS_REPLAY_MAX`, default 2000): only the newest N balls are replayed, starting at `firstSeq`, and the client should fetch anything older with `GET /balls?since=`. A `since` larger than `lastSeq` (client ahead of the server, for example after a database restore) gets `replay: 0` and then live balls.
- Other message types (all OURS, all ephemeral: no top-level `seq`, never replayed):
```
{"type":"commentary","matchId":"demo","ballSeq":120,"text":"...","source":"ai"}
{"type":"leaderboard","matchId":"demo","leaderboard":[...]}
{"type":"prediction_window","matchId":"demo","innings":1,"over":5,"status":"open"}
{"type":"chat","matchId":"demo","message":{id,userId,name,text,ts}}
{"type":"innings_summary","matchId":"demo","innings":1,"round":5,"highlights":["...","...","..."]}
```
- `commentary` replaces the line of ball `ballSeq`, which was sent earlier with a template line. It is never sent to a client before that ball. The stored ball and the ring are changed too, so a later replay or `GET .../balls` already carries the new line.
- `innings_summary` is sent once, some seconds after the innings ended. Clients that were away read `GET .../summaries`.
- Ordering guarantee: `ball` messages are sent in strictly increasing `seq`, with no gap after `since` and none between replayed and live balls, and no duplicates.
- Close codes: 4400 bad parameters; 4404 unknown match; 4408 client too slow (send buffer over `WS_MAX_BUFFERED_BYTES`, default 256 KB), reconnect with the last seen `seq`; 1012 server restarting or shutting down; 1013 try again later (per-IP limit `WS_MAX_PER_IP` 300, global limit `WS_MAX_TOTAL` 1500, or too many database replays queued or waiting longer than `WS_REPLAY_QUEUE_TIMEOUT_MS`); 1009 message too big.
- Liveness: protocol ping every `WS_PING_MS` (25 s); a socket that misses two pongs is terminated.
- Replay source: from a ring buffer of the newest `WS_RING_SIZE` (2500, more than `WS_REPLAY_MAX`) balls when it covers the gap, otherwise from the database in chunks of 500, at most `WS_REPLAY_CONCURRENCY` (4) database replays at once with `WS_REPLAY_QUEUE_MAX` (200) waiting.

## Predictions
`POST /api/matches/:id/predictions` with `{innings, over, bucket}` (token required, fan or admin). `over` is zero-based (0..19). `bucket` is `0-5`, `6-10` or `11+`. The server derives `round`; the client never sends it.
- Open target: an over of the match's current innings and round that has no ball yet; or over 0 of the next innings during the last over of the current one (its round is `round + 1` after innings 2). A started or past over: 409 `PREDICTION_LOCKED`. Any other innings: 409 `INNINGS_NOT_ACTIVE`. Bad body: 400 `VALIDATION_ERROR`. Unknown match: 404. No or bad token: 401.
- One per fan per (round, innings, over), decided by a unique constraint: 409 `ALREADY_PREDICTED`; the first prediction is kept.
- 201 `{ "prediction": {id, innings, over, bucket, status:"pending"} }` (the body also carries `round`).
- Per-user limit 30 requests a minute (`PREDICTION_RATE_PER_MIN`): 429 `RATE_LIMITED` with `Retry-After`.
- Lock rule: the request holds a share lock on the match row and stores `placed_after_seq`, the last ball seq it saw. The first ball of the predicted over always has a higher seq.
- Scoring when the over's last legal ball is written: exact bucket 10 points, adjacent bucket 3 (`0-5`~`6-10`, `6-10`~`11+`), otherwise 0. Over runs are the sum of `total_runs`, extras included. Settlement runs in the same statement as that ball. An over cut short by the innings ending, and overs that never start, become `void` with 0 points.
- `GET /api/matches/:id/predictions/me` (OURS): the caller's latest 50, newest first: `{ "predictions": [ {id, round, innings, over, bucket, status:"pending"|"scored"|"void", points, actualRuns} ] }`.
- `GET /api/matches/:id/prediction-window` (OURS, public): `{ matchId, round, innings, over, nextInnings }`. `over` is the next unstarted over of this innings, or `null` in the last over; `nextInnings` is `{round, innings, over: 0}` while the last over is being bowled, else `null`.

## Leaderboard
`GET /api/matches/:id/leaderboard?limit=` is public (default 50, max 100) and returns `{ "leaderboard": [ {rank, userId, name, points, score, correct, adjacent} ] }`. `points` and `score` carry the same value (the statement does not name the field). `correct` counts exact buckets, `adjacent` counts 3-point results. Sorted by points desc, then earliest last scoring prediction, then name. No emails. Cached for 1 s and dropped when an over settles.

## Realtime messages for predictions
Ephemeral room messages: sent only to sockets that are live, never replayed, never before `hello`, and they carry no top-level `seq`.
- `{type:"prediction_window", matchId, round, innings, over, status:"open"|"locked"}`: `locked` when the first ball of an over is written, `open` for the next unstarted over (and over 0 of a new innings).
- `{type:"leaderboard", matchId, leaderboard:[top 20 rows]}`: after any settlement. Clients refetch over HTTP for their own row.

## Chat
`POST /api/matches/:id/chat` with `{text}` (token required). `text` is trimmed and must then be 1..500 characters.
- 201 `{ "message": {id, userId, name, text, ts} }`: `id` is a string (bigint), `name` is the author's display name, `ts` is ISO 8601. The same `message` is then sent over WS to the match room.
- Checks, in this order: token (401 `UNAUTHORIZED`), body (400 `VALIDATION_ERROR`: missing, not a string, empty after trimming, over 500), rate limit (429), match (404 `MATCH_NOT_FOUND`), moderation rules (422), moderation model (422), store, broadcast.
- Rate limit: 5 messages per rolling 10 seconds per user: the 6th is 429 `RATE_LIMITED` with `Retry-After` in whole seconds (1..10). Every well-formed attempt counts, blocked ones included, and the limit is checked on arrival, before any moderation. A 400 does not count. The count is kept in memory per server instance (lost on restart, not shared between instances).
- Moderation: rules first (abuse, slurs, threats, sexual harassment, link spam; English and Hindi/Telugu in Latin letters). A rule hit is final. Text that passes the rules and is not trivially harmless (very short, emoji only, a few plain cheers) is then classified by an LLM within about 1.5 s; if no model answers in time, the message is allowed (the rules already ran) and counted in `/api/health/details` `moderation.skipped`.
- Blocked: 422 `{"error":"This message was blocked by chat moderation","code":"CONTENT_BLOCKED"}`. The text is not echoed, not stored and not broadcast.

`GET /api/matches/:id/chat?limit=50&before=<id>` (OURS): public, no token.
- 200 `{ "messages": [{id, userId, name, text, ts}], "hasMore": bool }`: the newest `limit` messages with `id < before` (all, when `before` is absent), oldest first inside the page. Page backwards by passing the first `id` of a page as the next `before`. Names only, never emails.
- `limit` defaults to 50 and is capped at 100. 400 `VALIDATION_ERROR` for a `limit` that is not a positive integer or a `before` that is not a message id; 404 `MATCH_NOT_FOUND`.
- Retention: the newest 2,000 messages per match are kept.

## Ask the match
`POST /api/matches/:id/ask` with `{question}` returns 200 `{ "answer": "..." }`. OURS extras in the same object: `answerable` (bool), `evidence` (`[{label,value}]`). Unanswerable questions get a fixed refusal text in `answer` with `answerable:false`. If every AI provider fails, 503 `AI_UNAVAILABLE`. Scope of data: the match being played (the current `round`) and the one before it; anything else is refused.
- No token needed. With a valid token the limit counts per user, otherwise per IP (a bad token counts as none): 20 questions per rolling minute (`ASK_RATE_MAX`, `ASK_RATE_WINDOW_MS`), then 429 `RATE_LIMITED` with `Retry-After`.
- `question` is trimmed and must be 1..500 characters: 400 `VALIDATION_ERROR`. Unknown match: 404 `MATCH_NOT_FOUND`.
- Common questions are recognised by full-question patterns and need no provider, so 503 only ever answers an unusual question. The model picks a lookup; every word and number of `answer` and `evidence` comes from the server.
- An innings with no balls yet, or one whose balls are no longer stored, is said plainly in `answer` with `answerable: true`.

## Simulate (admin only)
`POST /api/matches/:id/simulate`, body optional `{action}`: `fire` (default, emit one ball now), `start` (idempotent), `stop`.
- No token 401, fan token 403, admin 200 `{ "ok": true, "running": bool, "lastSeq": n }`; `fire` (the default) also returns the new ball as `ball`. Unknown match 404 `MATCH_NOT_FOUND`; invalid action 400. Admin access is decided by the role stored in the database, not the token claim.
- 120 calls a minute per admin account, every action counted (the public test admin is one account, shared by everybody who uses it). Then 429 `RATE_LIMITED` with `Retry-After` in seconds, and no ball is bowled.
- `stop` on `demo` is refused with 409 `DEMO_ALWAYS_LIVE`; `start` on `demo` just reports running.

## Bonus endpoints (OURS)
- Wicket notifications (built in M8). All but the key need a token (401 `UNAUTHORIZED`).
  - `GET /api/push/key` (public): 200 `{ "publicKey": "..." }`, or `null` when the server has no keys; the page then hides the feature.
  - `POST /api/push/subscribe` with what the browser's `PushSubscription.toJSON()` gives, `{endpoint, keys: {p256dh, auth}}`: 201 `{ "subscribed": true }`. Repeating it is harmless, and moves the browser to the user who is logged in now. `endpoint` must be an https address of a known browser push service (Google, Mozilla, Apple, Microsoft) and the keys must be real ones, else 400 `VALIDATION_ERROR`. A user keeps the 10 newest browsers. 20 calls a minute per user, then 429 `RATE_LIMITED`. 503 `PUSH_DISABLED` without server keys.
  - `DELETE /api/push/subscribe` with `{endpoint}`: 200 `{ "subscribed": false }`, whether or not it existed. Only the caller's own.
  - `POST /api/push/test` with `{endpoint}`: sends a test notification to that browser of the caller. 200 `{ "sent": true }` once the push service has accepted it; 404 `SUBSCRIPTION_NOT_FOUND`, 503 `PUSH_FAILED` or `PUSH_DISABLED`. 5 a minute per user, then 429 `RATE_LIMITED`.
  - The notification itself is JSON `{title, body, tag}`. A subscription gets at most one for a wicket in 60 seconds.
- `GET /api/matches/:id/summaries` (public, built in M6): 200 `{ "summaries": [ {matchId, round, innings, highlights: ["...","...","..."], source: "ai"|"template", createdAt} ] }`, the latest 10, newest first, `[]` before the first innings has ended. Unknown match: 404 `MATCH_NOT_FOUND`. The three highlights are the top scorer, the best bowling and the most expensive over. `source` is `ai` when at least one of them was worded by a model.
- `GET /api/matches/:id/scorecard` (public, built in M7): 200 `{ matchId, lastSeq, innings: [...] }`: the innings being played first, then the one before it (missing before the second innings, or when some of its balls are no longer stored). Everything is counted up to ball `lastSeq`. Each innings is `{ round, innings, current, team, runs, wickets, legalBalls, overs, runRate, batting: [{name, runs, balls, fours, sixes, strikeRate, out}], bowling: [{name, legalBalls, overs, runs, wickets, economy}], extras: {total, wides, noBalls, byes, legByes}, fallOfWickets: [{wicket, player, kind, bowler, runs, overs}] }`. Batters are in the order they came in; `out` is how the batter got out, or `null` for not out. Unknown match: 404 `MATCH_NOT_FOUND`.

## Health details (OURS)
`GET /api/health/details` returns `{ status, database, databaseLatencyMs, uptimeSeconds, simulator: { status: "running"|"stopped", lastSeq, lastBallAgeMs, round, innings } }`. It also carries `realtime` (M3), `pools` (`main` and `writer`: `{total, idle, waiting}`), `llm` (configured provider names, daily budget and use, per-provider call, success, failure and breaker counters, with `failureKinds`, the count of each reason a call failed: `timeout`, `http_<status>` (any status but 200, so also 202), `not_json`, `malformed` (JSON without a text answer), `cannot_connect`, `connection_lost` (the answer broke off), `bad_header` (the key holds a character a header cannot carry) and `bad_url` (the base URL is not a URL); and the same per feature with its budget; never keys or model ids), `moderation` (`{checks, blocked, skipped, cacheHits, harmless}`), `commentary` (`{attached, upgraded, rejected: {reason: n}, providers: {name: {calls, accepted, rejected, avgMs, maxMs}}}`), `ask` (`{questions, patterns, routed, cached, refused, unavailable}`), `summaries` (`{stored, reworded, rejected}`) and `push` (`{enabled, sent, failed, removed}`). All counters start at 0 when the process starts. `status` is `degraded` and `database` is `down` when the lookup fails or takes over 2 s. `simulator.status` describes this instance; the other fields come from the match row, so any instance reports the last ball whichever instance wrote it.
