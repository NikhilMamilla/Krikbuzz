# Requirements Checklist

Last updated: 2026-12-23. Status values: NOT STARTED, IN PROGRESS, IMPLEMENTED (untested), VERIFIED LOCAL, VERIFIED DEPLOYED. Nothing is VERIFIED without its test passing. The statement says mandatory items count only if they work on the live link, so every mandatory item must reach VERIFIED DEPLOYED.

VERIFIED DEPLOYED is used only where a live run is recorded in `docs/DEVELOPMENT_LOG.md`: 21 Dec (`smoke`, `burst`) and 23 Dec (`ask:smoke`, `chat:smoke`, `ws:load`, `predictions:smoke`, `check:invariants`, `ws:chaos`). M1 to M7 are deployed. The bonus features (B1 to B3) are not yet.

## Evaluation weights (from the statement)
| Area | Points | Our focus |
|---|---|---|
| Auth and roles | 10 | Secure hashing, JWT, server-side roles, tests |
| Live feed and data model | 12 | Sequenced balls, replay, correct scorecard (invariant checker) |
| Realtime | 20 | Largest item: 50 clients on the live link, every ball within 1 s, reconnect replay |
| Predictions and leaderboard | 15 | Locking, scoring, no double predictions (race tests) |
| Fan chat | 10 | Realtime, 5 per 10 s, AI moderation |
| AI features | 18 | Grounded commentary and answers, guardrails, never blocks the feed |
| Engineering | 15 | Contract tests, unit tests, docs, commits across the days, UX |
| Bonus | +30 | Any bonus feature working live |
Total mandatory 100.

## Statement checklist before submitting (also in the portal)
- [ ] Repo is public, with commits across the 5 days (commits on 21, 22 and 23 Dec so far; the owner checks that the repo is public)
- [ ] No secrets in the repo or its history (CI has a secret scan; the owner checks its result on GitHub)
- [ ] Live link works in an incognito window (owner)
- [x] README.md: setup, `.env.example`, test logins, feature status, AI usage log
- [x] ARCHITECTURE.md: diagram, data model, trade-offs
- [x] Required endpoints and names kept exactly (`apps/server/test/contract.test.ts`)
- [ ] Live link stays up until 31 Jan, works without us

## Mandatory
| ID | Requirement | Acceptance test | Milestone | Status |
|---|---|---|---|---|
| M1.1 | Signup and login with `{email,password,name}` and `{email,password}` returning `{token,user}` | Contract test: ok, duplicate email 409, bad password 401 | M1 | VERIFIED DEPLOYED: `smoke` and `burst` live, 21 Dec; `contract.test.ts`, `signup.test.ts`, `login.test.ts` |
| M1.2 | Secure password storage | Unit: hash differs from password, verify works, parameters documented | M1 | VERIFIED LOCAL: `password.test.ts`, `rehash.test.ts`. Cannot be seen from outside; the same code is deployed |
| M1.3 | Bearer token auth | Contract test: protected route 401 without or with bad token | M1 | VERIFIED DEPLOYED: `smoke` live, 21 Dec; `contract.test.ts`, `tokens.test.ts` |
| M1.4 | Roles fan/admin enforced on server | Fan token on `/simulate` gets 403; tampered token 401; signup cannot choose role | M1 | VERIFIED DEPLOYED: `smoke` live, 21 Dec (fan 403, no token 401); changed token and role in the signup body: `contract.test.ts`, `signup.test.ts` |
| M2.1 | Every delivery stored with sequence number | Integration: N ticks give N rows, restart neither loses nor resets | M2 | VERIFIED LOCAL: `ballStore.test.ts`, `simulator.test.ts`, restart test in DEVELOPMENT_LOG (M2) |
| M2.2 | Strictly increasing contiguous seq per match | Invariant checker plus unique constraint | M2 | VERIFIED DEPLOYED: `check:invariants` live, 23 Dec: 4,592 balls, 0 problems; unique constraint |
| M2.3 | Scoreboard: runs, wickets, overs (legal balls only), run rate, correct to the ball | Property test: recompute from raw fields equals stored cumulative fields; wide and no-ball do not advance overs | M2 | VERIFIED DEPLOYED: `check:invariants` live, 23 Dec: 4,592 balls, 0 problems; `rules.test.ts`, `scorecard.test.ts` |
| M2.4 | Always-live match `demo`, at least one ball every 3 s, loops forever | Deployed soak 30 min: max gap under 3 s; crosses innings and round boundaries | M2 | VERIFIED DEPLOYED while the server is awake: median gap 2.500 s over 4,592 balls, across innings and rounds (`check:invariants` live, 23 Dec). NOT met while the free server sleeps: the same run shows pauses of 1.5 to 10 hours. No 30-minute soak was run |
| M2.5 | `GET /api/matches` and `GET /api/matches/:id/balls?since=` | Contract tests including `{balls:[...]}` and empty `since` beyond last | M2 | VERIFIED DEPLOYED: `ask:smoke` live, 23 Dec, reads the ball list; `contract.test.ts`, `matches.test.ts` |
| M3.1 | `/ws?matchId&since`, every ball `type:"ball"` with integer seq | Real `ws` client test | M3 | VERIFIED DEPLOYED: `ws:load` live, 23 Dec; `contract.test.ts`, `ws.test.ts` |
| M3.2 | Fan-out to every client within 1 s | 50-client load script on the deployed URL: p99 commit-to-receive under 1 s | M3 | VERIFIED DEPLOYED: `ws:load` live, 23 Dec: 50 clients, at most 152 ms between the first and the last client, nothing missed |
| M3.3 | Reconnect with last seq gets every missed ball in order before live ones | Chaos test: random kills, reconnect, contiguous with no duplicates; 1,000-iteration handoff race test | M3 | VERIFIED DEPLOYED: `ws:chaos` live, 23 Dec: 750 sessions, 0 problems; `handshakeRace.test.ts` (1,000 rounds) |
| M3.4 | Concurrent clients correct | 50 simultaneous connects with varied `since` | M3 | VERIFIED DEPLOYED: 50 sockets at once live, 21 and 23 Dec; different `since` values: `realtimeE2E.test.ts`, `hub.test.ts` (local) |
| M4.1 | Predict next-over bucket `{innings,over,bucket}` | Contract test valid, invalid bucket 400 | M4 | VERIFIED DEPLOYED: `predictions:smoke` live, 23 Dec: all passed; `predictionsApi.test.ts`, `contract.test.ts` |
| M4.2 | One prediction per fan per over | 20 parallel posts: exactly one 201, rest 409 | M4 | VERIFIED DEPLOYED: a second prediction refused in `predictions:smoke` live, 23 Dec; 20 at once: `placePrediction.test.ts`, `predictionsApi.test.ts` (local) |
| M4.3 | Locked when the over starts | Race test with first ball of the over | M4 | VERIFIED DEPLOYED: a late prediction refused in `predictions:smoke` live, 23 Dec; the race itself: `lockRace.test.ts` (500 rounds, and a control without the lock that fails; local) |
| M4.4 | Scored after the over: 10 exact, 3 adjacent | Table test over all bucket pairs; settlement integration test; double settle changes nothing | M4 | VERIFIED DEPLOYED: points after a real over in `predictions:smoke` live, 23 Dec; every bucket pair: `settlement.test.ts` |
| M4.5 | Live leaderboard | WS update after settlement; ordering and ties | M4 | VERIFIED DEPLOYED: `predictions:smoke` live, 23 Dec; `announce.test.ts`, `predictionsApi.test.ts` |
| M5.1 | Realtime chat per match | Message in match A invisible in B; WS delivery | M5 | VERIFIED DEPLOYED: `chat:smoke` 11 of 11 live, 23 Dec; other match gets nothing: `chatApi.test.ts` |
| M5.2 | 5 messages per 10 s | 6th rejected 429, window slides, per user | M5 | VERIFIED DEPLOYED: `chat:smoke` live, 23 Dec; 12 requests at once: `chatApi.test.ts` |
| M5.3 | AI moderation, HTTP 422 | Abuse corpus 422, benign corpus 201, LLM down still blocks rule hits, blocked text not stored or broadcast | M5 | VERIFIED DEPLOYED: `chat:smoke` live, 23 Dec: abuse gets 422, reaches nobody and is not stored. That was the word rules. A block by the model itself has not been recorded live (`moderation.blocked` in `/api/health/details`); locally: `llmModeration.test.ts` |
| M6.1 | One line of AI commentary per ball, from ball data only | Prompt builder test: prompt holds only that ball's fields; every ball eventually has a line | M6 | VERIFIED DEPLOYED: `ask:smoke` live, 23 Dec: AI lines on 9 of 10 balls, the other one had a template line; `commentaryLines.test.ts` |
| M6.2 | Never blocks the live feed | Fault injection: LLM hangs 30 s, tick cadence and latency unchanged | M6 | VERIFIED LOCAL: `commentaryService.test.ts`, timing with and without AI in DEVELOPMENT_LOG (M6) |
| M6.3 | Ask the match answers from stored data, never invents a number | Golden questions ("who is the top scorer?") match SQL; numeric validator test | M6 | VERIFIED DEPLOYED: `ask:smoke` live, 23 Dec, answers compared with the ball list; `askFacts.test.ts`. The number check was replaced by server-written answers (D45) |
| M6.4 | Refuses what the data cannot answer | Out-of-scope corpus returns refusal | M6 | VERIFIED DEPLOYED: `ask:smoke` live, 23 Dec; `askRouting.test.ts`, `askApi.test.ts` |
| M7.1 | Responsive mobile UI | Playwright at 360, 768, 1280, no horizontal scroll | M7 | VERIFIED LOCAL: every screen at 360, 390, 768 and 1280 px in a browser: no sideways scroll, targets at least 44 px, score stays visible. Again in both themes at 320, 375 and 1366 px (M9 audit) |
| M7.2 | Loading, empty, error states | Each screen under slow, empty and failing API | M7 | VERIFIED LOCAL: each state forced in a browser: server waking, 500, offline, empty, expired login, silent socket, server restart |
| M7.3 | Keyboard accessibility | Tab through every flow, visible focus, no traps | M7 | VERIFIED LOCAL: every flow done with the keyboard only; focus visible; skip link |
| M7.4 | Screen-reader basics | Landmarks, labels, throttled polite live region for new balls, axe clean | M7 | VERIFIED LOCAL: automated accessibility check: no violations on any screen or forced state; 7 announcements for 7 events in 16 balls (`live.test.ts`). Repeated in both themes at 320 and 700 px: no violations; contrast in `theme.test.ts`. Not checked with a real screen reader |

## Good to have and bonus (priority order)
| ID | Feature | Acceptance test | Milestone | Status |
|---|---|---|---|---|
| G2 | AI innings summary with 3 highlights when an innings ends | Highlights grounded in SQL facts, validator, template fallback, shown live | M6 | VERIFIED LOCAL: `summary.test.ts`, a real innings end in DEVELOPMENT_LOG (M6). Deployed; no live run recorded |
| B1 | Voice "Ask the match" | Works in Chrome on the live link via Web Speech API | M8 bonus | VERIFIED LOCAL, in part: `voice.test.ts`, and a browser run with a simulated recogniser (start, words, silence, every error, no permission, unsupported). Not tried with a real voice; not deployed |
| B2 | PWA that works offline for the scorecard | Installable; offline reload shows last scorecard | M8 bonus | VERIFIED LOCAL: Chrome reports it installable; offline reload, server killed, back online, second build replaces the first; `sw.test.ts`, `savedCard.test.ts`. Not deployed |
| B3 | Push notifications for wickets | Subscribe on live link, wicket triggers a notification | M8 bonus | VERIFIED LOCAL: a test message and a real wicket arrived in Chrome through Google's push service; `push.test.ts`. The pop-up itself was not seen (Chrome ran without a window). Not deployed; the live site needs the three `VAPID_*` values |
| G1 | Redis pub/sub across 2 instances | Cannot run live on the free host; local docker-compose demo only, so it earns nothing unless a second instance is possible | Skipped unless host changes | SKIPPED |
| X | Extra features beyond the list | Only after every item above is VERIFIED DEPLOYED | Stretch | NOT STARTED |
