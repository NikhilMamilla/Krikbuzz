# M0 — Foundation (prompt for the implementation engineer)

## Context
We are building **Krikbuzz Live**, a mobile-first real-time cricket match centre, for a full-stack build challenge. Scoring is 50 percent automated tests on the live link and 50 percent a 20-minute walkthrough of the code, so everything must be simple enough for one person to explain. Deadline Sun 27 Dec 2026, 23:59 IST. You are an independent engineer, not a code generator: challenge anything below that you think is wrong.

Read first, in this order: `docs/RULES.md` (binding; it overrides this prompt if they conflict; re-read it before every commit), `docs/PROJECT_CONTEXT.md`, `ARCHITECTURE.md` (repo root; currently a planned design), `docs/API_CONTRACT.md` (the exact required endpoints), `docs/TECH_STACK.md`, `docs/DECISION_LOG.md`, `docs/DEPLOYMENT_GUIDE.md`, `docs/REQUIREMENTS_CHECKLIST.md`, `docs/TESTING_STRATEGY.md`. The working directory is the repository root. It contains only documentation. Inspect it before changing anything, and `git init` if it is not a repository yet.

Hard facts to keep in mind:
- Required endpoints and names must stay exactly as written in `docs/API_CONTRACT.md` ("Required by the statement" table). Examples: `GET /api/health` returns exactly `{"status":"ok"}`; signup takes `{email,password,name}`; WebSocket path is `/ws?matchId=<id>&since=<seq>`.
- Hosting is Render free (512 MB RAM, a very small CPU, sleeps without traffic, one instance) plus Supabase free Postgres. No card. Free services must boot fast and resume cleanly.
- We use Postgres transactions with `SELECT ... FOR UPDATE` and `FOR SHARE`, so the database connection must support multi-statement transactions (no transaction-mode pooling).

## Step -1: repository hygiene (before anything else)
The owner has already run `git init` and installed local hooks. Verify, do not redo:
- `git status` works; `git config user.name` and `user.email` are set to the owner. Never change them.
- `.git/info/exclude` lists `CLAUDE.md` and `.claude/`. These never get committed.
- `.git/hooks/commit-msg` and `.git/hooks/pre-commit` exist and block attribution trailers, tool names in messages, and the local assistant files. Never use `--no-verify`.
- Create `.claude/settings.local.json` yourself with exactly this content, so your own commit and PR attribution is switched off: `{ "includeCoAuthoredBy": false, "attribution": { "commit": "", "pr": "" } }`. It is excluded from Git; confirm with `git status` that it does not appear.
- Make the first commit of the existing docs yourself as the first action: message `Add planning and architecture documents`. Check `git diff --cached --stat` first and confirm no local-only file is staged.
If any of these is missing, stop and tell the owner instead of improvising.

## Step 0: review before coding (about 15 minutes)
Review the architecture and stack docs. If you think any decision is wrong or risky (Fastify plus raw `ws`, the schema, the single-service layout, scrypt, Drizzle versus Kysely, the planned simulator or commentary approach), write `docs/proposals/M0-review.md` with problem, proposal, trade-offs and risk to the mandatory requirements. Then continue with everything not affected. Do not deviate silently: say so in your report.

## Objective
A walking skeleton that installs, builds, tests, runs, and is ready to deploy, which every later milestone builds on.

## Scope
1. **Monorepo**: npm workspaces `apps/server`, `apps/web`, `packages/shared`. TypeScript strict. Root scripts: `dev`, `build`, `test`, `typecheck`, `lint`, `db:migrate`. Node 22 LTS (`.nvmrc`, `engines`).
2. **packages/shared**: zod schemas and TypeScript types for the objects in `docs/API_CONTRACT.md`: ball, score, user, auth bodies and responses, prediction, leaderboard row, chat message, ask response, error body, and the WS message union. Export the bucket enum. Keep paths and field names in one place.
3. **apps/server**:
   - Fastify app factory `buildApp(config)` so tests can start it on a random port.
   - Config module validating env with zod; fail fast with a clear message; never log secrets. Provide `.env.example` with names and placeholders only (see `docs/TECH_STACK.md` for the list).
   - Postgres pool (size configurable, small default) and a migration framework: `npm run db:migrate`, also run on boot when `RUN_MIGRATIONS=true`, idempotent.
   - **Initial migration** for the full schema in `ARCHITECTURE.md` section 2 (users, matches, balls, predictions, chat_messages, innings_summaries, push_subscriptions) with the listed constraints and indexes. Enable `citext`. Improve the schema if you find a flaw and explain why.
   - `GET /api/health` returning exactly `{"status":"ok"}` and `GET /api/health/details` returning database and simulator status (simulator can be a stub). pino JSON logging with request id.
   - Graceful shutdown on SIGTERM (close HTTP, WS, pool).
   - Serve `apps/web/dist` with SPA history fallback when it exists, never shadowing `/api` and `/ws`.
   - A raw `ws` upgrade handler on `/ws`: validate `matchId` and `since` (close 4400 on bad params), send a `hello` message for now. Real logic comes in M3; prove the upgrade path works through Fastify.
4. **apps/web**: Vite + React + TypeScript + Tailwind, mobile-first shell (header, bottom tab bar placeholder for Live, Predict, Chat, Ask) and a page calling `/api/health` with loading, ok and error states. Add a web app manifest placeholder; no feature logic yet.
5. **Tests**: Vitest. At least: config validation; `/api/health` exact body; WS upgrade accepts valid and rejects invalid params; migration applies to an empty database and is re-runnable; shared schema round-trip. Integration tests use a real Postgres (docker compose service, or `DATABASE_URL_TEST`), no database mocks.
6. **Dev ergonomics**: `docker-compose.yml` for local Postgres. Check whether Docker is available on this Windows machine; if not, say so and document using a hosted dev database (a separate Supabase project) instead.
7. **Docker**: multi-stage Dockerfile building shared, web and server; non-root runtime, honours `$PORT`, runs migrations then starts; sets a Node heap limit safely below 512 MB. Verify `docker build` if Docker exists; otherwise state it was not verified.
8. **CI**: GitHub Actions workflow: install, typecheck, lint, test with a Postgres service, build, and a secret scan (gitleaks or equivalent) so no keys ever reach history.
9. **README.md and ARCHITECTURE.md at the repo root** (required by the submission): README covers what the project is, setup, `.env.example`, how to run, test and build, test logins (placeholders for now), feature status table (all items NOT STARTED except foundation), and an **"AI usage log" section** that honestly lists which AI tools are used for what (planning and design documents, implementation assistance, and the runtime LLM providers) and states that the owner reviews the code. `ARCHITECTURE.md` already exists at the root; keep it consistent with what you build. Remove the pointer file `docs/ARCHITECTURE.md`.
10. **Docs**: update `docs/DEVELOPMENT_LOG.md` and any doc your work changes.

## Out of scope
Auth logic, simulator, cricket rules, real WS fan-out, predictions, chat, AI, real UI, deployment to Render (the owner will connect it after reviewing M0). Do not build these early.

## Hard rules
- No secrets in Git, ever. `.gitignore` covers `.env`, `node_modules`, `dist`. Never print or commit keys.
- Commit history matters (the evaluators read it across the days): small logical commits with clear imperative messages, authored by the configured git user. Do **not** add `Co-Authored-By` or any tool attribution trailers or "generated with" text to commits, code comments or docs. Never squash or force-push. The README's AI usage log is where AI use is documented, honestly.
- Do not add a dependency without a one-line reason in the report. Prefer few, well-maintained packages. Avoid native modules that complicate Docker or Windows installs.
- The dev machine is Windows: use cross-platform npm scripts or Node scripts.
- Do not claim anything works unless you ran it. State exactly what you ran.

## Acceptance criteria
- `npm install && npm run typecheck && npm run lint && npm test` pass from a clean checkout.
- `npm run db:migrate` creates all tables on an empty Postgres and is safe to run twice.
- `npm run dev` serves the web shell and the server; the shell shows the `/api/health` result.
- A raw WebSocket client connecting to `/ws?matchId=demo&since=0` receives `hello`; invalid params close with 4400.
- `docker build` succeeds, or the report says it could not be tried and why.
- CI workflow file is present and consistent with the scripts; root `README.md` and `ARCHITECTURE.md` exist.

## Report back (use this structure)
1. What was implemented, with files created or modified.
2. Commands run and their results (actual outputs, including failures).
3. Deviations from the docs and why.
4. Problems, risks, things you could not verify.
5. Proposed improvements or objections (also in `docs/proposals/` if substantial).
6. Suggested next task.
