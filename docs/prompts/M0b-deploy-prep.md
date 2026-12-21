# M0b: deployment preparation and live smoke tooling (prompt for the implementation engineer)

## Context
M0 to M1b are accepted. The app must run on the free path chosen in D18: one Docker web service on Render (free, Singapore, 0.1 CPU, 512 MB, sleeps after 15 minutes without inbound traffic) plus Supabase free Postgres, kept awake by external pings. The owner will click through the Render and Supabase dashboards; your job is to make that fast and safe, and to give us tools that prove the live link works. You cannot and must not create accounts, enter credentials or deploy yourself.

Read `docs/RULES.md` first (binding), then `docs/DEPLOYMENT_GUIDE.md`, `docs/DECISION_LOG.md` (D18, D26 to D32), `docs/TECH_STACK.md`, `docs/proposals/M1-review.md` and the current `Dockerfile`.

First action: `git status`; commit pending documentation changes with the message `Record deployment decisions and add M0b prompt`.

## Scope
1. **Faster boot**: today migrations run on every start (advisory lock plus per-file checks) and total boot to first health was 20 to 44 s at 0.1 CPU. Add a fast path: one query that lists applied migrations; if every migration file is already applied, skip locking and applying. Keep migrations before listening (schema must exist when the port opens). Log timestamps for: process start, config loaded, migrations done, listening, seed done. Measure boot to first successful `/api/health` at `--cpus 0.1 --memory 512m` and report before and after. Also check whether Node module load time is a big part (try `NODE_ENV=production`, no tsx at runtime, built JS only) and report anything cheap that helps.
2. **Memory safety**: confirm the container sets `NODE_OPTIONS=--max-old-space-size=384` (or a measured better value) so Node stays under 512 MB, and report peak RSS from your burst test.
3. **render.yaml** (Render Blueprint) at the repo root for one free Docker web service: region singapore, plan free, `healthCheckPath: /api/health`, auto deploy from `main`, and env vars: `NODE_ENV=production`, `RUN_MIGRATIONS=true`, `SEED_USERS=true`, `TRUST_PROXY=true`, `LOG_LEVEL=info`, the public seed accounts from the README (D27), `JWT_SECRET` with `generateValue: true`, and `DATABASE_URL` with `sync: false` (the owner pastes it in the dashboard; never put it in the file). Use only keys Render's blueprint spec supports; if you are unsure of one, say so in the report instead of guessing. Do not include secrets. Keep it free of tool names.
4. **Keep-alive workflow**: `.github/workflows/keepalive.yml`, scheduled every 5 minutes plus manual run, that calls `${{ vars.LIVE_URL }}/api/health` with a few retries and a 60 s timeout, and does nothing (exit 0 with a notice) when `LIVE_URL` is not set. It is the second pinger; UptimeRobot is the first. Note in the file why (free service sleeps).
5. **Live smoke script** `scripts/smoke.mjs <baseUrl>` (Node 22, built-ins plus the existing `ws` dependency, no new dependency): `GET /api/health` exact body; `GET /api/health/details`; signup of a random user then login then `GET /api/auth/me`; seeded admin login and simulate returns 501 for admin, 403 for fan, 401 without a token; open `wss://.../ws?matchId=demo&since=0` and expect `hello`; open 50 concurrent WebSocket connections and expect `hello` on all within 10 s. Print a clear PASS or FAIL per check with timings, exit non-zero on any failure, never print tokens or passwords. Add `scripts/burst-auth.mjs <baseUrl>`: 50 concurrent signups then 50 concurrent logins with status counts and slowest and mean time. Add npm scripts `smoke` and `burst`. Run both against a local server and paste results.
6. **Docs**: rewrite `docs/DEPLOYMENT_GUIDE.md` sections that need it with an exact click-by-click owner checklist (Supabase: new project in Singapore, where to copy the session-mode pooler connection string and replace the password placeholder; Render: New, Blueprint from the repo, paste `DATABASE_URL`, deploy; UptimeRobot: HTTP monitor on `/api/health` every 5 minutes; GitHub: repository variable `LIVE_URL`; first checks to run). State which values are secret and where each lives. Update `README.md` (live link placeholder, how to run the smoke script), `docs/DEVELOPMENT_LOG.md`, and `.env.example` if names changed.
7. **Dockerfile review**: confirm non-root, `$PORT` honoured, built web assets served, `.dockerignore` fine; run `docker build` and a container run at 0.1 CPU and paste results. Fix anything wrong.

## Out of scope
Deploying, creating accounts, any dashboard work, new product features, M2.

## Hard rules
Everything in `docs/RULES.md`. Commit frequently: one commit per numbered item, each passing typecheck, lint and tests. No attribution lines or tool names in commits, code, workflows or docs. Never `--no-verify`. No secrets anywhere. Nothing claimed that you did not run.

## Acceptance
- typecheck, lint, test, build pass (paste results).
- Boot time before and after the fast path, at 0.1 CPU, in a table.
- `npm run smoke -- http://localhost:3000` and `npm run burst -- http://localhost:3000` pass locally; paste output.
- `render.yaml` and the keep-alive workflow are valid; say how you checked them and what you could not check.
- The deployment guide checklist is complete enough that a person who has never used Render can follow it.

## Report back
1. What changed (full commit list).
2. Measurements.
3. Anything in `render.yaml` or the workflow you are unsure about.
4. Deviations and decisions for me.
5. Not verified.
6. Suggested next task.
