# M2 review: points for the owner

## 1. Compare-and-set instead of `SELECT ... FOR UPDATE` (deviation from ARCHITECTURE.md section 3)
The prompt and the architecture describe: lock the match row, read the last ball, compute, insert, commit (BEGIN, SELECT, INSERT, UPDATE, COMMIT: 5 round trips). Against a database in Tokyo (about 70 ms per query) that is about 350 ms per ball. The implementation writes a ball with one statement:
`WITH upd AS (UPDATE matches SET last_seq = $new, sim_state = ... WHERE id = $1 AND last_seq = $expected RETURNING id) INSERT INTO balls ... SELECT ... FROM upd`.
The UPDATE takes the same row lock, so two writers still serialise, and a writer that read stale state inserts nothing and reloads. `UNIQUE (match_id, seq)` remains the last safety net. The state for the next ball lives in `matches.sim_state`, written in the same statement, so the previous ball does not have to be read. Measured: 1 query per ball; 99 ms median per ball with 70 ms of added latency per query. Tests: racing writers, stale writer, duplicate insert refused.
Cost: M4 settles predictions in the same transaction as the ball. That needs an explicit transaction (BEGIN, the statement above plus settlement, COMMIT), so it will use about 3 round trips on over-end balls only. Plain balls keep 1.

## 2. Polling rule in the Live tab
The prompt says poll every 2 s while the tab is visible and focused. A browser that is visible but not focused (a second monitor, an automated test with no focus) would otherwise freeze the score. The tab polls every 2 s when visible and focused, every 10 s when visible but not focused, and not at all when hidden. M3 replaces polling with the WebSocket.

## 3. Innings end only at 20 overs or 10 wickets
Changed on 2026-12-25: the second innings now also ends when the target is passed. What was decided in M2:

As specified. The second innings does not stop when the first innings total is passed, because the demo loops and the prompt gives only those two end conditions. Easy to add later (the rules engine would need the target).

## 4. Other choices
- `SIM_ENABLED` is on by default only when `NODE_ENV=production`, so tests and `npm run dev` do not write balls unless asked. `render.yaml` already sets `NODE_ENV=production`.
- `/api/health/details` simulator `status` was `stub`; it is now `running` or `stopped` for this instance, with `lastSeq`, `lastBallAgeMs`, `round`, `innings` read from the match row.
- `scripts/smoke.mjs` now checks the simulate guard with `{action: "stop"}` on `demo` (admin 409, fan 403, none 401) because an admin call without a body now writes a ball.
- The simulate endpoint supports `start` and `stop` for any existing match, not only `demo` (extra matches have to be inserted by hand; none is seeded).
- Players' dismissal: a wicket always dismisses the striker, including run-outs. Strike rotation and "who is out" are not visible through the API, so the invariant checker does not test them; the engine tests do.

## 5. Open risks
- The 3 s cadence on Render at 0.1 CPU is not measured yet. Locally on a quiet machine the gap is 2.47 to 2.53 s; on a busy machine gaps reached 4 to 6 s and once 21 s with no error logged. A 30-minute soak on the live link is the real test.
- A deploy restarts the process: the first ball after a restart arrives after boot time (25 s here), so a restart is a visible pause, not a catch-up burst.
