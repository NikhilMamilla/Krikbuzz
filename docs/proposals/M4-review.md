# M4 review: points for the owner

## 1. Placing a prediction costs about five round trips
`BEGIN`, lock the match row, read state, insert, `COMMIT`. On the Tokyo database (about 70 ms a query) that is roughly 350 ms per prediction. A single statement was tried on paper and rejected: after waiting for the lock it could use a stale snapshot, which would break the lock rule. If the evaluator's burst is large, the cheaper fix is to reduce the reads, not to drop the lock.

## 2. A held share lock delays the ball writer
The ball update needs the match row exclusively, so it waits for in-flight prediction transactions. They are short, but at a very high prediction rate a ball can be delayed by a few round trips. The 30 per minute per-user limit and the short transaction bound this. `ws:load` with the new messages shows no regression (spread p95 12.6 ms), but that run had no prediction traffic.

## 3. The Predict tab opens its own socket
The Live tab has a socket of its own and the Predict tab has another, live-only one (no replay). Simpler than sharing state between tabs; the cost is two sockets per fan while both are mounted. If this matters, lift one socket into a provider.

## 4. The leaderboard message carries only the top 20
The client then refetches the board and its own predictions over HTTP. This keeps messages small and avoids sending one fan's data to everyone. The price is one extra request per settled over per Predict-tab client.

## 5. In-process bus (known limit)
Window and leaderboard messages, like balls, only come from the instance that runs the simulator. Multi-instance needs the Redis seam (bonus G1).

## 6. The dev database must be migrated
The local server only migrates on boot when `RUN_MIGRATIONS=true`. The first smoke run against a stale dev database returned 500 on POST predictions. The smoke script now hints at this when no prediction can be placed. The live deployment migrates on boot.

## 7. Process note: one commit was made with a failing test
Commit `bb4057e` was made while one test (the leaderboard announcement test) was failing, because my gate script piped the test output and hid the exit code. `9eb7ba2` fixes the test and the gate now fails on any error. Nothing was amended, per the rules.

## 8. Browser check quirks
- The demo simulator runs fast, so the open over often changed between a snapshot and a click.
- In development, React runs effects twice, so the console shows one "WebSocket is closed before the connection is established" warning from the first socket. The second connects normally.
