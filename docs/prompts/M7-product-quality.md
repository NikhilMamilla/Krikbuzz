# M7: product quality and submission documents

Read first: `docs/RULES.md`, `docs/problem-statement.md` (M7, evaluation checklist, submission form),
`docs/API_CONTRACT.md`, `docs/REQUIREMENTS_CHECKLIST.md`. All rules apply. M1 to M6 are live and passing their smoke
tests: do not regress them. No bonus features in this milestone.

The judge is an evaluator on a phone or in an incognito window who has never seen the app.

Order: A, B, C. Each part is complete (checked, committed) before the next one. Commit this prompt first.

## Part A: screens (M7)
- First visit, logged out: within a few seconds it must be obvious what this is, that the match is live, and what
  logging in adds. Live score, feed and Ask work without an account. Offer the public test logins on the login screen.
- Mobile first. Check 360, 390, 768 and 1280 px: no sideways scroll, touch targets at least 44 px, the score stays
  visible while the feed scrolls, inputs not hidden by the on-screen keyboard.
- Every screen has loading, empty, error (with retry) and offline/reconnecting states. Include the cold start of a
  sleeping free server and an expired or invalid token. Force each state and check it.
- Keyboard: every flow works without a mouse, visible focus, logical order, correct tab and dialog patterns, skip link.
- Screen reader: landmarks, one `h1`, labelled controls, errors announced, and a polite live region for balls that
  does not read out everything every 2.5 s (announce wickets, boundaries and over ends).
- Contrast at least 4.5:1 for text, no meaning by colour alone, respect reduced motion, 200% zoom.
- Scorecard: batting and bowling lines for the current innings and the previous one, plus fall of wickets, as in
  `GET /api/matches/:id/scorecard` in the contract (build the endpoint if it is missing, reusing the M6 queries, and
  test it against the ball list).
- Remove developer-facing widgets or wording from the user interface.
- Run an automated accessibility check (axe, not shipped to users) on every screen and report the findings.

## Part B: contract tests
One clearly named test file that exercises every endpoint in the problem statement with the exact method, path, body
and response shape, including auth failures, the 422, the 429, and the WebSocket `?since=` replay. Fix anything that
differs from the statement.

## Part C: submission documents (accurate to the code as built)
- `README.md`: what it is, live link, setup that works from a fresh clone (try it from a clean clone and fix what
  fails), every variable in `.env.example`, test logins, how to run tests and smoke scripts, a feature status table
  with honest states and evidence, known limitations, and the AI usage log (add the M7 line; keep it truthful).
- `ARCHITECTURE.md`: a diagram GitHub renders, the data model, the ball path, reconnect replay, how invented stats are
  prevented, trade-offs, and "what breaks first at 100,000 fans" with the order in which we would fix it.
- `docs/REQUIREMENTS_CHECKLIST.md`: bring every row up to date. Mark `VERIFIED DEPLOYED` only where there is a recorded
  live run (see `docs/DEVELOPMENT_LOG.md`). Add the owner's live M6 results of 23 Dec: `ask:smoke` all passed with AI
  commentary on 9 of 10 balls, `chat:smoke` 11 of 11, `ws:load` 50 clients, spread max 152 ms, nothing missed.
- `docs/WALKTHROUGH_NOTES.md`: short plain-language answers to the three walkthrough questions, with file and function
  names so the owner can study them.

## Evidence and report
Run `scripts/check.sh` and `npm run build`. Commit after every small step. Never amend, rebase, squash or use
`--no-verify`. No attribution lines or tool names in commits, code or docs. Never print or commit `.env` values.
Do not push or deploy.

Report: what changed; commands with real results; screen widths and states actually checked; what was not verified
(say so for a real screen reader or phone); deviations; next step.
