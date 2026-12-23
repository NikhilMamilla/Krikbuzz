# M6: AI commentary, "Ask the match", innings summary

Read first: `docs/RULES.md`, `docs/problem-statement.md` (M6, G2), `docs/API_CONTRACT.md`, `ARCHITECTURE.md` section 8,
`docs/proposals/M5-review.md`. All rules apply. M1 to M5 are live and passing: do not regress them.

Order: Part 0, then A, B, C. Each part is complete (tests, commits) before the next one starts.

## Part 0: housekeeping
1. Commit this prompt.
2. In the README AI usage log add, truthfully: an AI coding assistant wrote and tested the M2 to M4 code (simulator and
   live feed, WebSocket hub, predictions and leaderboard) under the same rules.
3. In `render.yaml` set `MODERATION_DEADLINE_MS=2500` (the owner has set it in the dashboard).
4. Record the two design changes below in `docs/DECISION_LOG.md` and `ARCHITECTURE.md`.

## Two design changes (with reasons)
- **D44, supersedes the batch size in D9.** Free daily request limits are far lower than D9 assumed (Google
  Flash-Lite is reported at about 500 a day). Six balls per call is 240 calls per viewed hour. Batch about 24 upcoming
  balls per call (configurable), and give each feature its own share of the budget.
- **D45, supersedes D10.** A check that "every number appears in the snapshot" cannot catch a real number attached to
  the wrong player. For "Ask", the model only chooses a query; SQL computes; the server writes the sentence.

If you find a concrete flaw in either, say so before building it.

## Part A: budgets and commentary
### Budgets
- Per feature (commentary, ask, moderation, summary) and per provider, so commentary can never use up the allowance
  that moderation and Ask need. Limits come from env with conservative defaults (assume 500 a day on Google, 50 on
  OpenRouter; NVIDIA unknown). Document every variable in `.env.example`, `render.yaml` and the deployment guide.
- A 429 opens that provider's breaker for longer than a normal failure and honours `Retry-After`. Decide whether the
  breaker should be per feature, and say why.
- Optional per-provider commentary model (for example `GOOGLE_COMMENTARY_MODEL`). Run `npm run llm:check`; if a model
  with a much higher free daily limit (such as a Gemma 4 model) is listed and returns valid JSON, use it for
  commentary. Do not guess model IDs.
- `/api/health/details` shows calls, successes and failures per feature.

### Commentary
- Every ball already has a template line. AI lines are an improvement on top and must never delay or block a ball:
  no model call and no extra database round trip on the ball writer's path.
- Plan upcoming balls with the same pure, seeded rules the simulator uses, and ask for their lines in one call.
  Attach a ready line at insert time with source `ai`. A planned line is used only if that ball's facts are identical
  to the facts it was written from (restart, admin `fire` and innings change must be safe).
- The model receives each ball's own fields only. Validate per line: one line, length cap, no number and no player
  name that is not in that ball's fields, no wicket or boundary claim the ball does not support. A bad line falls back
  to the template; it does not fail the batch.
- Call the model only while someone is watching (WebSocket client or ball read in the last few minutes). Health pings
  do not count. When a viewer arrives after idle, upgrade the latest balls so AI lines appear within a few seconds.
- A late upgrade updates the stored ball (main pool, never the writer pool), sends a `commentary` message
  (`ballSeq`, no `seq`), and must also be what a later replay or `GET .../balls` returns, including the in-memory ring.
- UI: the feed replaces the template line when the upgrade arrives.

## Part B: "Ask the match"
`POST /api/matches/:id/ask {question}` exactly as in `API_CONTRACT.md`.
- A fixed, typed list of queries computed in SQL from stored balls, covering at least: score and overs, run rate,
  target and runs needed, top scorer, a batter's runs/balls/4s/6s, most wickets, a bowler's figures, economy, extras,
  fours and sixes, last wicket, fall of wickets, partnership, runs in a given over, last over, current batters and
  bowler, previous innings and previous round where it is retained.
- Follow cricket scoring: run outs are not the bowler's wicket, byes and leg byes are not charged to the bowler, wides
  and no-balls are not legal balls.
- Routing: strict full-question patterns for the common questions (so they work with every provider down), otherwise
  the model returns JSON naming one query and its parameters, or `unsupported`. Validate it strictly; player and team
  names must exist in this match. The model never writes any part of the answer.
- A loose keyword match is not allowed: "top scorer in the 2011 World Cup", another match, career figures, opinions
  and predictions must all get the fixed refusal (`answerable:false`).
- No pattern match and no model available: 503 `AI_UNAVAILABLE`. An innings with no balls yet says so plainly.
- Rate limit per user (or per IP if the contract allows anonymous), length cap, injection tests (the question is data).
- UI: an Ask tab with suggested questions, the answer with its evidence, loading, refusal, error and rate-limit states,
  keyboard and screen-reader support.

## Part C: innings summary (G2)
- At innings end, off the ball path, compute three highlights from SQL facts using the Part B queries. The model may
  only rephrase each one; validate with the Part A rules and fall back to the template sentence.
- Store in `innings_summaries` (once, safe across restarts), push `innings_summary` over the WebSocket, serve
  `GET /api/matches/:id/summaries`, and show a card in the UI.

## Tests and evidence
- The SQL queries agree with an independent computation from the ball list over many seeded innings.
- Unanswerable and adversarial question table; validator table; budget isolation (commentary exhausted, moderation
  and Ask still call); all providers down (feed unaffected, template lines, pattern questions still answered).
- Show ball timing with commentary running (largest gap, before and after).
- `scripts/ask-smoke.mjs <baseUrl>`: asks real questions, checks each number against `GET .../balls`, checks refusals,
  and reports the share of recent balls with AI commentary. It must pass locally.
- Run the full gate with `scripts/check.sh`, and `npm run build`. Check the UI in a browser at phone width.

## Commits and report
Commit after every small step. Never amend, rebase, squash or use `--no-verify`. No attribution lines or tool names in
commits, code or docs. Never print or commit `.env` values. Do not push or deploy.

Report: what was built; commands with real results; what each model did (accepted and rejected lines, latency); calls
used per viewed hour; deviations; what is not verified; objections; next step.
