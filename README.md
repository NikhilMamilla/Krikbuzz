# Krikbuzz Live

A mobile-first, real-time cricket match centre built for a full-stack build challenge: a live scoreboard and ball-by-ball feed over WebSocket, next-over predictions with a leaderboard, match-scoped fan chat with moderation, and "Ask the match" answers grounded in stored data.

Design and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md). Required endpoints and shapes: [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

## Stack
TypeScript everywhere. Node 22, Fastify, raw `ws`, PostgreSQL, React 18 + Vite + Tailwind. npm workspaces: `apps/server`, `apps/web`, `packages/shared` (zod schemas shared by both).

## Setup
Requirements: Node 22 (see `.nvmrc`), npm 10+, and Docker for a local Postgres (or any Postgres you can reach).

```bash
npm install
cp .env.example .env              # then edit DATABASE_URL; never commit .env
docker compose up -d db           # local Postgres on localhost:5433
npm run db:migrate                # create the schema; safe to run repeatedly
npm run dev                       # server on :3000, web on :5173 (proxies /api and /ws)
```

With the compose database, use `DATABASE_URL=postgres://postgres:postgres@localhost:5433/krikbuzz` and `DATABASE_URL_TEST=postgres://postgres:postgres@localhost:5433/krikbuzz_test` (local development values only).

Without Docker, point `DATABASE_URL` at any Postgres 14+ (a separate hosted dev database works). Use a direct or session-mode connection; transaction-mode pooling breaks the row locks the design relies on.

### Environment
All variables are listed in [.env.example](.env.example); `DATABASE_URL` and `JWT_SECRET` (32+ characters) are required. The server validates them at start and exits with a clear message naming the bad variable (never its value). Set `RUN_MIGRATIONS=true` to migrate on boot (the Docker image does).

Auth defaults are tuned for the free 0.1 CPU host: `SCRYPT_N=2048` (stored per hash, so it can be raised on a bigger host without breaking existing accounts), at most 2 hashes at once with up to 200 waiting for at most 25 s, 600 auth attempts per minute per IP and 20 failed logins per minute per email. Set `TRUST_PROXY=true` behind Render.

The demo match simulator runs when `SIM_ENABLED=true` (the default when `NODE_ENV=production`, off otherwise); `SIM_TICK_MS` sets the tick (default 2500). Only one simulator needs to run: a second instance skips ticks while another is writing.

## Live link
Live URL: <https://krikbuzz-live-3plp.onrender.com> (Render free, Singapore; database on Supabase). See [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) for how it was deployed. The Render free service sleeps when idle; the first request after a sleep can take over a minute, and two pingers keep it awake.

Check a running server (local or live) with:
```bash
npm run smoke -- http://localhost:3000     # health, signup/login/me, role guards, WebSocket hello, 50 sockets
npm run burst -- http://localhost:3000     # 50 concurrent signups, then 50 logins
npm run ws:load -- http://localhost:3000   # 50 live sockets for 60 s: spread, delay, missed/duplicated/reordered
npm run ws:chaos -- http://localhost:3000  # sockets that drop and reconnect for 120 s: any gap or duplicate fails
```
`smoke` and `burst` use only Node 22 and the installed `ws`. They never print tokens or passwords. Run them against a server started with `SEED_USERS=true` and `AUTH_RATE_IP_PER_MIN` of at least 200 (the default is 600). Each `burst` run creates 50 throwaway fan accounts.

## Commands
| Command | What it does |
|---|---|
| `npm run dev` | Server (watch mode) and Vite dev server together |
| `npm run build` | Build shared, web and server |
| `npm test` | Vitest across workspaces; needs Postgres (`DATABASE_URL_TEST`, created automatically if missing) |
| `npm run typecheck` | TypeScript strict, all workspaces |
| `npm run lint` | ESLint |
| `npm run smoke -- <url>` | End-to-end check of a running server |
| `npm run burst -- <url>` | 50 concurrent signups then logins |
| `npm run ask:smoke -- <url>` | Checks Ask answers against the ball list, refusals, and the share of AI commentary lines |
| `npm run db:migrate` | Apply pending SQL migrations from `apps/server/migrations` |

## Docker
```bash
docker build -t krikbuzz-live .
docker run -p 3000:3000 -e DATABASE_URL=... -e JWT_SECRET=<32+ chars> krikbuzz-live
```
Multi-stage, non-root, honours `$PORT`, runs migrations on boot, caps the Node heap at 320 MB for a 512 MB host.

## Test logins
Public on purpose (the evaluators need an admin). They are created at boot when `SEED_USERS=true`, from the `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `FAN_EMAIL` and `FAN_PASSWORD` variables, which `.env.example` sets to these values.

| Role | Email | Password |
|---|---|---|
| admin | `admin@krikbuzz.test` | `KrikAdmin2026!` |
| fan | `fan@krikbuzz.test` | `KrikFan2026!` |

Anyone can also sign up; signup always creates a `fan`. An existing seeded account is left untouched on later boots unless its configured password changes, in which case its password and role are reset.

## Feature status
| Area | Status |
|---|---|
| Foundation: monorepo, config, migrations, health, WebSocket upgrade, web shell, Docker, CI | DONE (M0) |
| Auth and roles (signup, login, `/api/auth/me`, role guards, rate limits, seeded logins, login screen) | DONE (M1) |
| Simulator, cricket rules, ball feed, matches endpoints, Live tab | DONE (M2) |
| WebSocket fan-out, `since` replay, reconnecting Live tab, load and chaos scripts | DONE (M3) |
| Predictions, settlement, leaderboard, Predict tab, `predictions:smoke` | DONE (M4) |
| Fan chat (rate limit, rules-first moderation with an LLM second step, Chat tab, `chat:smoke`) and ball writer protection | DONE (M5) |
| AI commentary (24 balls per call, only while somebody watches; template lines otherwise), Ask the match (answers computed in SQL and written by the server), `ask:smoke` | DONE (M6) |
| Bonus: innings highlights when an innings ends | DONE (M6) |
| Other bonus features | NOT STARTED |

## AI usage log
This section records how AI tools were used, and is kept up to date at each milestone.

- **Planning and design documents** (`docs/`, `ARCHITECTURE.md`): drafted with a general-purpose AI chat assistant, reviewed and decided on by the owner.
- **Implementation**: an AI coding assistant was used to write and test the code of milestones M0 and M1 (scaffold, schemas, server skeleton, migrations, web shell, Dockerfile, CI, authentication and its tests) under the rules in `docs/RULES.md`. Every command and test result reported for each milestone was actually run.
- **Implementation, M2 to M4**: an AI coding assistant wrote and tested the code of these milestones (ball simulator and live feed, WebSocket hub, predictions and leaderboard) under the same rules.
- **Implementation, M5**: an AI coding assistant wrote and tested the M5 code (one-round-trip prediction function and writer pool, the LLM client and `llm:check`, chat moderation, chat API, Chat tab, smoke and load scripts) under the same rules.
- **Implementation, M6**: an AI coding assistant wrote and tested the M6 code (per-feature budgets, the commentary pipeline, Ask the match, innings highlights, the Ask tab and `ask:smoke`) under the same rules.
- **Runtime LLM providers**: since M5, Google AI Studio, NVIDIA and OpenRouter free models (in that failover order) classify chat messages that pass the moderation rules; the model may only answer blocked or not blocked, and when none answers in time (2.5 s on the live site, 1.5 s by default) the message is allowed. Since M6 they also write commentary lines (each checked against its ball before use, with a template line as the fallback), pick the lookup for unusual "Ask the match" questions (the answer itself is computed and written by the server), and reword the three innings highlights (checked against the facts). With no provider available the app falls back to its own sentences, and only unusual questions get an error.
- The owner reviews the code and is responsible for being able to explain every file.
