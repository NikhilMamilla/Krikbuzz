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
All variables are listed with placeholders in [.env.example](.env.example). The server validates them at start and exits with a clear message naming the bad variable (never its value). Set `RUN_MIGRATIONS=true` to migrate on boot (the Docker image does).

## Commands
| Command | What it does |
|---|---|
| `npm run dev` | Server (watch mode) and Vite dev server together |
| `npm run build` | Build shared, web and server |
| `npm test` | Vitest across workspaces; needs Postgres (`DATABASE_URL_TEST`, created automatically if missing) |
| `npm run typecheck` | TypeScript strict, all workspaces |
| `npm run lint` | ESLint |
| `npm run db:migrate` | Apply pending SQL migrations from `apps/server/migrations` |

## Docker
```bash
docker build -t krikbuzz-live .
docker run -p 3000:3000 -e DATABASE_URL=... -e JWT_SECRET=<32+ chars> krikbuzz-live
```
Multi-stage, non-root, honours `$PORT`, runs migrations on boot, caps the Node heap at 320 MB for a 512 MB host.

## Test logins
Seeded admin and fan accounts arrive with the auth milestone; their credentials will be listed here.

## Feature status
| Area | Status |
|---|---|
| Foundation: monorepo, config, migrations, health, WebSocket upgrade, web shell, Docker, CI | DONE (M0) |
| Auth and roles | NOT STARTED |
| Simulator, ball feed, matches endpoints | NOT STARTED |
| WebSocket fan-out and `since` replay | NOT STARTED (only the upgrade path and a `hello` message exist) |
| Predictions and leaderboard | NOT STARTED |
| Fan chat and moderation | NOT STARTED |
| AI commentary and Ask the match | NOT STARTED |
| Bonus features | NOT STARTED |

## AI usage log
This section records how AI tools were used, and is kept up to date at each milestone.

- **Planning and design documents** (`docs/`, `ARCHITECTURE.md`): drafted with a general-purpose AI chat assistant, reviewed and decided on by the owner.
- **Implementation**: an AI coding assistant was used to write and test the code of milestone M0 (scaffold, schemas, server skeleton, migrations, web shell, Dockerfile, CI, tests) under the rules in `docs/RULES.md`. Every command and test result reported for M0 was actually run.
- **Runtime LLM providers** (planned for later milestones): Google AI Studio, NVIDIA and OpenRouter free models for commentary, moderation of borderline chat text and "Ask the match". Not used yet.
- The owner reviews the code and is responsible for being able to explain every file.
