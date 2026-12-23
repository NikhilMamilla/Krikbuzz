# Requirements Checklist

Last updated: 2026-12-21. Status values: NOT STARTED, IN PROGRESS, IMPLEMENTED (untested), VERIFIED LOCAL, VERIFIED DEPLOYED. Nothing is VERIFIED without its test passing. The statement says mandatory items count only if they work on the live link, so every mandatory item must reach VERIFIED DEPLOYED.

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
- [ ] Repo is public, with commits across the 5 days
- [ ] No secrets in the repo or its history
- [ ] Live link works in an incognito window
- [ ] README.md: setup, `.env.example`, test logins, feature status, AI usage log
- [ ] ARCHITECTURE.md: diagram, data model, trade-offs
- [ ] Required endpoints and names kept exactly
- [ ] Live link stays up until 31 Jan, works without us

## Mandatory
| ID | Requirement | Acceptance test | Milestone | Status |
|---|---|---|---|---|
| M1.1 | Signup and login with `{email,password,name}` and `{email,password}` returning `{token,user}` | Contract test: ok, duplicate email 409, bad password 401 | M1 | NOT STARTED |
| M1.2 | Secure password storage | Unit: hash differs from password, verify works, parameters documented | M1 | NOT STARTED |
| M1.3 | Bearer token auth | Contract test: protected route 401 without or with bad token | M1 | NOT STARTED |
| M1.4 | Roles fan/admin enforced on server | Fan token on `/simulate` gets 403; tampered token 401; signup cannot choose role | M1 | NOT STARTED |
| M2.1 | Every delivery stored with sequence number | Integration: N ticks give N rows, restart neither loses nor resets | M2 | DONE locally (M2) |
| M2.2 | Strictly increasing contiguous seq per match | Invariant checker plus unique constraint | M2 | DONE locally (M2) |
| M2.3 | Scoreboard: runs, wickets, overs (legal balls only), run rate, correct to the ball | Property test: recompute from raw fields equals stored cumulative fields; wide and no-ball do not advance overs | M2 | DONE locally (M2) |
| M2.4 | Always-live match `demo`, at least one ball every 3 s, loops forever | Deployed soak 30 min: max gap under 3 s; crosses innings and round boundaries | M2 | DONE locally (M2); not yet checked on the live link |
| M2.5 | `GET /api/matches` and `GET /api/matches/:id/balls?since=` | Contract tests including `{balls:[...]}` and empty `since` beyond last | M2 | DONE locally (M2) |
| M3.1 | `/ws?matchId&since`, every ball `type:"ball"` with integer seq | Real `ws` client test | M3 | NOT STARTED |
| M3.2 | Fan-out to every client within 1 s | 50-client load script on the deployed URL: p99 commit-to-receive under 1 s | M3 | NOT STARTED |
| M3.3 | Reconnect with last seq gets every missed ball in order before live ones | Chaos test: random kills, reconnect, contiguous with no duplicates; 1,000-iteration handoff race test | M3 | NOT STARTED |
| M3.4 | Concurrent clients correct | 50 simultaneous connects with varied `since` | M3 | NOT STARTED |
| M4.1 | Predict next-over bucket `{innings,over,bucket}` | Contract test valid, invalid bucket 400 | M4 | NOT STARTED |
| M4.2 | One prediction per fan per over | 20 parallel posts: exactly one 201, rest 409 | M4 | NOT STARTED |
| M4.3 | Locked when the over starts | Race test with first ball of the over | M4 | NOT STARTED |
| M4.4 | Scored after the over: 10 exact, 3 adjacent | Table test over all bucket pairs; settlement integration test; double settle changes nothing | M4 | NOT STARTED |
| M4.5 | Live leaderboard | WS update after settlement; ordering and ties | M4 | NOT STARTED |
| M5.1 | Realtime chat per match | Message in match A invisible in B; WS delivery | M5 | DONE locally: `chatApi.test.ts` broadcast tests (other match gets nothing), `chat:smoke`, `ws:load --chat-users` |
| M5.2 | 5 messages per 10 s | 6th rejected 429, window slides, per user | M5 | DONE locally: rate limit tests incl. 12 simultaneous requests, `chat:smoke` |
| M5.3 | AI moderation, HTTP 422 | Abuse corpus 422, benign corpus 201, LLM down still blocks rule hits, blocked text not stored or broadcast | M5 | DONE locally: `moderationRules.test.ts` table, `llmModeration.test.ts`, `chatApi.test.ts`; live model often too slow, then rules only (counted) |
| M6.1 | One line of AI commentary per ball, from ball data only | Prompt builder test: prompt holds only that ball's fields; every ball eventually has a line | M6 | DONE locally: `commentaryLines.test.ts`, `commentaryService.test.ts`; every ball has a template line, AI lines while somebody watches |
| M6.2 | Never blocks the live feed | Fault injection: LLM hangs 30 s, tick cadence and latency unchanged | M6 | DONE locally: `commentaryService.test.ts`, timing with and without AI in DEVELOPMENT_LOG |
| M6.3 | Ask the match answers from stored data, never invents a number | Golden questions ("who is the top scorer?") match SQL; numeric validator test | M6 | DONE locally: `askFacts.test.ts` (SQL against a separate count), `ask:smoke`. The validator was replaced by server-written answers (D45) |
| M6.4 | Refuses what the data cannot answer | Out-of-scope corpus returns refusal | M6 | DONE locally: `askRouting.test.ts`, `askApi.test.ts`, `ask:smoke` |
| M7.1 | Responsive mobile UI | Playwright at 360, 768, 1280, no horizontal scroll | M7 | NOT STARTED |
| M7.2 | Loading, empty, error states | Each screen under slow, empty and failing API | M7 | NOT STARTED |
| M7.3 | Keyboard accessibility | Tab through every flow, visible focus, no traps | M7 | NOT STARTED |
| M7.4 | Screen-reader basics | Landmarks, labels, throttled polite live region for new balls, axe clean | M7 | NOT STARTED |

## Good to have and bonus (priority order)
| ID | Feature | Acceptance test | Milestone | Status |
|---|---|---|---|---|
| G2 | AI innings summary with 3 highlights when an innings ends | Highlights grounded in SQL facts, validator, template fallback, shown live | M6 | DONE locally: `summary.test.ts`, card in the Live tab |
| B1 | Voice "Ask the match" | Works in Chrome on the live link via Web Speech API | M9 | NOT STARTED |
| B2 | PWA that works offline for the scorecard | Installable; offline reload shows last scorecard | M9 | NOT STARTED |
| B3 | Push notifications for wickets | Subscribe on live link, wicket triggers a notification | M9 | NOT STARTED |
| G1 | Redis pub/sub across 2 instances | Cannot run live on the free host; local docker-compose demo only, so it earns nothing unless a second instance is possible | Skipped unless host changes | SKIPPED |
| X | Extra features beyond the list | Only after every item above is VERIFIED DEPLOYED | Stretch | NOT STARTED |
