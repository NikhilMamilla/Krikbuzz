# M8: bonus features (voice Ask, offline scorecard, wicket push)

Read first: `docs/RULES.md`, `docs/problem-statement.md` (Bonus), `docs/API_CONTRACT.md`. All rules apply. M1 to M7 are
live: a bonus must never break or slow a mandatory feature. If one cannot be made reliable, leave it out and say so.

Order: Part 0, A, B, C. Finish, test and commit each before the next.

## Part 0: housekeeping
1. Commit this prompt.
2. Commit the owner's uncommitted changes to `scripts/ws-chaos.mjs` (a replayed ball may upgrade its commentary from
   template to AI; facts must be identical) and `scripts/check-invariants.mjs` (prints when long pauses happened).
   Review them first and fix any mistake.
3. Record these live runs of 23 Dec in the checklist, development log and README feature table: `predictions:smoke`
   all passed; `check:invariants` 4,592 balls, 0 problems, median gap 2.500 s; `ws:chaos` 750 sessions, 0 problems.
   The first chaos run of the evening failed with "differs between deliveries" under the old byte-for-byte rule.
   Confirm from the code whether a late commentary upgrade explains it, or whether something else could, and report.
   The same check found pauses of 1.5 to 10 hours while the free server slept. State that honestly under limitations.

## Part A: voice "Ask the match"
- A microphone button in the Ask tab using the browser's speech recognition. Show the recognised text, then send it
  through the existing ask endpoint. Optionally read the answer aloud, off by default, with a stop control.
- Hidden where unsupported; typing always works. Handle permission denied, no speech and errors. Keyboard and screen
  reader accessible. Say in the UI that the browser does the speech recognition.

## Part B: offline scorecard (PWA)
- Installable (manifest, icons, service worker). With no network, a reload shows the app and the last scorecard seen,
  clearly marked offline with the time it was saved.
- The service worker must not serve a stale app after a deploy: network first for pages, versioned cache, old caches
  removed. It must not intercept the WebSocket, and must not cache auth, chat or predictions.
- Test: install, go offline, reload, come back online; then a second build replaces the first without a manual clear.

## Part C: wicket push notifications
- Opt-in button only (never prompt on load), for logged-in users; unsubscribe in the same place. A "send me a test
  notification" button, rate limited, so an evaluator need not wait for a wicket.
- `POST` and `DELETE /api/push/subscribe` as in the contract, table `push_subscriptions`. Accept only https endpoints
  of known browser push services, so the server cannot be made to call arbitrary addresses. Cap subscriptions per user.
- Sending is off the ball writer's path and can never delay a ball. Remove subscriptions that return 404 or 410.
  At most one wicket notification per subscription per 60 s. With no VAPID keys the feature is hidden, not broken.
- Generate VAPID keys into the local `.env` without printing them. Tell the owner which variable names to copy to
  Render. Add them to `.env.example` and `render.yaml` as `sync: false`.
- Note in the README that iPhones need the app installed to the home screen first.

## Evidence and report
Contract and unit tests; `scripts/check.sh` and `npm run build`; a browser check at phone width, including the existing
tabs after the service worker is active. Update README, ARCHITECTURE, API contract and checklist with honest states.
Commit after every small step. Never amend, rebase, squash or use `--no-verify`. No attribution lines or tool names in
commits, code or docs. Never print or commit `.env` values. Do not push or deploy.

Report: what was built; commands with real results; what could not be tested here; deviations; next step.
