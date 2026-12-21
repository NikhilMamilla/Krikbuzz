# Development Log

Timezone IST. Update after every milestone with what was verified, what failed and what changed. Commit at least once every day through 27 Dec (small, logical commits; never squash or force-push, because the evaluators look at commits across the days).

## Working agreement
- Each backend milestone ships its own minimal UI slice, so there is no last-day UI crunch. M7 is polish and accessibility.
- After every milestone: a one-page "how this works" note in WALKTHROUGH_NOTES.md, and the product owner answers three questions about it without notes. The submission says the owner understands every line.
- README "AI usage log" is updated at each milestone with what AI tools were used for. It must be true.
- No tool attribution lines (Co-Authored-By) in commits, per owner preference.

## Milestones and schedule
| Milestone | Scope | Target | Status |
|---|---|---|---|
| M0 | Monorepo scaffold, shared contract package, env validation, DB migrations (full schema), `/api/health`, Dockerfile, CI with secret scan, README and ARCHITECTURE.md at repo root | Mon 21 | Built and verified locally; awaiting owner review |
| M0b | First deploy of the skeleton to Render + Supabase; verify WS upgrade works through Render; set up pingers | Tue 22 morning | Not started |
| M1 | Auth, roles, seeded admin and fan, contract tests | Tue 22 | Built and verified locally; awaiting owner review |
| M2 | Cricket rules engine, simulator (seeded, resumes), balls, matches endpoints, `/simulate`, invariant checker, feed UI | Tue 22 - Wed 23 | Not started |
| M3 | WS hub, `since` replay, backpressure, 50-client load and chaos scripts, live UI | Wed 23 - Thu 24 | Not started |
| M4 | Predictions, lock, settlement, leaderboard (+UI) | Thu 24 | Not started |
| M5 | Chat, rate limit, moderation, 422 (+UI) | Fri 25 morning | Not started |
| M6 | Commentary pipeline, Ask the match, grounding tests (+UI) | Fri 25 | Not started |
| M7 | UI polish, loading/empty/error states, keyboard, screen reader, axe | Sat 26 morning | Not started |
| M9 | Bonus in order: G2 summary, voice Ask, PWA offline scorecard, wicket push (each only when verified live) | Sat 26 | Not started |
| M8 | Full scenario suite against the live URL, fixes, README, ARCHITECTURE.md, walkthrough rehearsal | Sat 26 evening - Sun 27 | Not started |

Freeze Sun 27 at 14:00. Target submission 18:00. Hard deadline 23:59. Links lock at submission, so verify everything first.

## Risk register
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Hidden-test shapes differ from our assumptions (D20, status codes) | Medium | High | Tolerant choices, contract tests, keep names exact, avoid extra top-level `seq` fields |
| Render sleeps or restarts, tests hit a cold service | Medium | Very high | Three pingers, fast boot, health check, resume logic |
| Free-tier terms change or Render asks for a card | Low to medium | Very high | Docker everywhere; fall back to a VM if a payment method appears |
| 0.1 CPU too slow for 50 clients plus simulator | Medium | High | Serialise WS once, no per-client work, load test on the live host at M3 |
| Replay/live race loses a ball | Medium | High | Handshake in ARCHITECTURE.md section 4, 1,000-iteration race test |
| LLM quotas exhausted | High | Medium | Batched calls, viewer gating, provider chain, template fallback, budget cap |
| Abuse text not blocked when LLM down | Medium | High | Rules-first moderation |
| Database full on Supabase free | Medium | High | 7-day retention job, monitor size |
| Not understanding the code in the walkthrough (50 percent of the mark is the walkthrough) | Medium | Very high | Per-milestone understanding checks, WALKTHROUGH_NOTES.md |
| Last-day deploy break | Low | Very high | Freeze at 14:00 on 27 Dec |

## Log
- 2026-12-21: Planning docs written; real problem statement received and reconciled; decisions D1 to D23 recorded. Hosting path A chosen (Render free + Supabase free + pingers). LLM providers: NVIDIA, Google AI Studio, OpenRouter free. Bonus targets: G2, voice, PWA, push. M0 prompt prepared in `docs/prompts/M0-foundation.md`.
- 2026-12-21 (M0): Foundation built. Verified locally: typecheck, lint and 30 tests pass (8 shared, 22 server against real Postgres 16 in Docker); `db:migrate` creates 8 tables and is a no-op on the second run; `npm run dev` serves the shell (health shown as "Server is up") and a raw WebSocket gets `hello`, bad params close 4400; Docker image builds, runs as user `node`, migrates on boot and exits 0 on SIGTERM. Not verified: the CI workflow (never ran on GitHub), the secret scanner (not installed locally), anything on Render or Supabase. Review notes and schema additions: `docs/proposals/M0-review.md`.
- 2026-12-21 (M1): Auth built. Verified locally: typecheck, lint, build clean; 102 tests pass (9 shared, 82 server against real Postgres, 11 web). Real HTTP run against the dev server: signup 201 (role in body ignored), duplicate with upper-case email 409, login 200, wrong password 401, `/api/auth/me` 200, simulate as fan 403, as seeded admin 501, no token 401. Browser run (Vite dev server): empty submit shows inline alerts and focuses the first bad field; sign up, reload keeps the session, log out clears the stored token, wrong password shows an alert that receives focus, a tampered stored token is dropped on reload. Measured on a 0.1 CPU / 512 MB container: a hash takes about 2 s at the default cost, so a burst of 20 signups takes up to 36 s (see `docs/proposals/M1-review.md`, item 1, owner decision). Not verified: screen-reader behaviour with a real screen reader, the CI workflow on GitHub, anything on Render.
- 2026-12-21 (M1b): Auth hardened for the evaluator's burst. Rate limits now 600 per minute per IP and 20 failed logins per minute per email; scrypt default N=2048 (measured at 0.1 CPU / 512 MB, see `docs/proposals/M1-review.md`); hash queue 200 with a 25 s maximum wait; weaker hashes upgraded at login; seeding runs after listen in the background. Verified: typecheck, lint, 92 server tests, build; at 0.1 CPU, 50 signups plus 50 logins all succeed in about 10 s at N=2048. Boot to first health is still 20 to 44 s at 0.1 CPU because of Node start and migrations. Not verified: Render itself.
- 2026-12-21 (M0b): Deploy prep, nothing deployed. Added a migration fast path (one query; skips locking when every migration is applied), boot timestamps in the log, a 60 s first database connect timeout (a cold boot at 0.1 CPU crashed twice on the old 10 s limit when Node started 100 to 200 s late), `render.yaml`, `keepalive.yml`, `scripts/smoke.mjs`, `scripts/burst-auth.mjs` and the owner checklist in `docs/DEPLOYMENT_GUIDE.md`. Boot-time before/after numbers at 0.1 CPU are unreliable because the development machine was heavily loaded (20 s to 255 s for the same image); the owner decided to measure on the live host instead. Verified locally: full test suite passes on HEAD; smoke and burst pass against a local server. Not verified: `render.yaml` on Render, `keepalive.yml` on GitHub, anything on Supabase.
- 2026-12-21 (first live deployment): Deployed from `render.yaml` to https://krikbuzz-live-3plp.onrender.com (Render free, Singapore; Supabase session pooler, project in Tokyo). Run from the owner's machine against the live URL: `npm run smoke` 10/10 PASS; `npm run burst` 50 signups all 201 (slowest 3.9 s) and 50 logins all 200 (slowest 3.3 s); 50 concurrent WebSockets all got `hello` in 536 ms; `/api/health/details` reports database ok. Real Render CPU is faster than the 0.1 CPU container benchmark, so `SCRYPT_N` could be raised later (stored hashes keep their own cost). Render asked for no card. Not measured yet: cold-start time after a sleep.
- 2026-12-21 (M2): Cricket rules engine, seeded simulator, matches/balls/simulate endpoints, retention job, richer health details, invariant checker (tests and CLI) and a polling Live tab. Verified locally against Postgres 16: typecheck, lint, build and tests pass; the server ran 16+ minutes with the simulator on; `npm run check:invariants -- http://localhost:3000 demo` on 488 balls (seq 1 to 488, across 3 innings and a round change): 0 problems. Cadence on a quiet machine, 75 consecutive gaps: min 2.467 s, median 2.501 s, max 2.534 s. On a busy machine (browser, build and other work running) gaps reached 4 to 6 s and one of 21.5 s although the server logged no failure; that is host contention, not the simulator, and it is why the soak must be repeated on Render. Restart: the server was killed and started again, seq continued 476 to 477 with no gap and no burst (first new ball 25 s later, boot time). Two servers on one database: 26 balls in 65 s, the same as one writer. Write path: 1 query per ball (23 ms median locally, 99 ms median with 70 ms added per query). Browser check of the Live tab on a phone-sized viewport: loading skeleton, scoreboard and feed updating by themselves, empty state ("Waiting for the first ball"), error state with retry and recovery were all seen. Not verified: the deployed soak on Render and Supabase, behaviour in a hidden tab (the pause rule is unit tested only), screen-reader output.
