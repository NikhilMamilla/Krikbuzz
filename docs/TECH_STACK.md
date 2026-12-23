# Tech Stack

Last updated: 2026-12-21. Backend language confirmed by the product owner: TypeScript on Node.

| Area | Choice | Why | Main alternative and why not |
|---|---|---|---|
| Language | TypeScript, strict mode, everywhere | One language, shared contract types, explainable in the walkthrough | |
| Runtime | Node.js 22 LTS | Stable, good WS performance at this scale | Bun/Deno: more deploy risk |
| Repo layout | npm workspaces: `apps/server`, `apps/web`, `packages/shared` | Shared zod schemas = one API contract | Two repos: contract drift |
| HTTP | Fastify | Fast, schema validation, small footprint on a 512 MB host | Express: slower; NestJS: too heavy |
| Validation | zod (shared) | Validates requests, types the client, backs contract tests | |
| WebSocket | `ws` on the Fastify HTTP server (manual upgrade) | Full control over `since` handshake, backpressure, heartbeat | socket.io: custom protocol breaks a plain `/ws` client in the tests |
| Database | PostgreSQL | Row locks, unique constraints, transactions are exactly what ordering/locking needs | MongoDB: no locks/constraints of this kind |
| DB access | `pg` plus hand-written SQL migrations in M0; Kysely to be decided at M2 (see docs/proposals/M0-review.md); raw SQL for `FOR UPDATE/SHARE` | Typed queries without hiding transactions | Prisma: weaker control of locks |
| Auth | scrypt (node:crypto, async, concurrency-limited), JWT HS256 | No native module, stateless | argon2/bcrypt native builds: deploy risk |
| Frontend | React 18 + Vite + Tailwind, installable PWA | Fast to build, mobile-first | Next.js: SSR not needed |
| Client data | React state, a small WS store, plain `fetch` | Enough | Redux: unnecessary |
| LLM access | One OpenAI-compatible client, provider chain: Google AI Studio, NVIDIA, OpenRouter free | All three speak the same API shape; failover when a free quota runs out. Built in M5 over plain `fetch` (no SDK); model IDs come from `npm run llm:check` | Single provider: one 429 kills AI |
| Push | Web Push (VAPID) with `web-push` | Bonus: wicket notifications | |
| Voice | Browser Web Speech API in the client | Bonus: voice Ask, no server cost | |
| Tests | Vitest, real Postgres in tests, custom Node load scripts with `ws`, Playwright (few) | | k6: WS correctness checks harder |
| CI | GitHub Actions: typecheck, lint, tests with Postgres service, secret scan | | |
| Container | One multi-stage Dockerfile, non-root | Same artifact everywhere; portable if a real VM becomes available | |
| Logging | pino JSON with request id | Cheap and searchable | |
| Hosting | Render free web service (Singapore) + Supabase free Postgres (Singapore) + external keep-alive pings | Only no-card path with Node and Postgres | See DEPLOYMENT_GUIDE.md for limits and risks |

## Free-tier facts that shape the design (checked 21 Dec 2026; re-verify before relying on them)
- Render free web service: spins down after 15 minutes without inbound traffic, about one minute to wake, 750 instance hours a month, small CPU and 512 MB RAM, ephemeral disk, one instance only. Render's free Postgres expires after 30 days, so it is not used.
- Supabase free Postgres: 500 MB, paused after one week of inactivity, no card.
- LLM free tiers: NVIDIA about 40 requests per minute with a limited credit allowance; Google AI Studio limits per model per day (a Gemma model about 14,400 a day, Flash-Lite models about 500 a day); OpenRouter free models are heavily limited. Groq's free tier is being cut and is not used.
- Cloudflare Workers + Durable Objects considered and rejected: needs a rewrite and its free daily limits sit at our steady-state load.

## Environment variables (names only; never commit values)
`DATABASE_URL`, `JWT_SECRET`, `PORT`, `NODE_ENV`, `SEED_USERS` (true/false), `JWT_EXPIRES_DAYS` (7), `SCRYPT_N` (2048, minimum 2048), `SCRYPT_R` (8), `SCRYPT_P` (1), `HASH_CONCURRENCY` (2), `HASH_QUEUE_MAX` (200), `HASH_MAX_WAIT_MS` (25000), `TRUST_PROXY` (false; true on Render), `AUTH_RATE_IP_PER_MIN` (600), `AUTH_RATE_EMAIL_FAILS_PER_MIN` (20), `DB_POOL_MAX` (5), `DB_WRITER_POOL_MAX` (2), `RUN_MIGRATIONS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `FAN_EMAIL`, `FAN_PASSWORD`, `SIM_TICK_MS`, `LLM_PROVIDERS` (ordered list), `GOOGLE_API_KEY`, `GOOGLE_MODEL`, `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `GOOGLE_BASE_URL`, `NVIDIA_BASE_URL`, `OPENROUTER_BASE_URL` (optional overrides), `LLM_DAILY_BUDGET` (5000), `LLM_PROVIDER_TIMEOUT_MS` (4000), `CHAT_RATE_MAX` (5), `CHAT_RATE_WINDOW_MS` (10000), `MODERATION_DEADLINE_MS` (1500), `MODERATION_PROVIDER_TIMEOUT_MS` (1400), `GOOGLE_BUDGET`, `NVIDIA_BUDGET`, `OPENROUTER_BUDGET` (requests per UTC day and feature, for example `commentary=300,ask=80,moderation=100,summary=20`), `GOOGLE_COMMENTARY_MODEL`, `NVIDIA_COMMENTARY_MODEL`, `OPENROUTER_COMMENTARY_MODEL` (optional), `COMMENTARY_BATCH` (24), `COMMENTARY_IDLE_MS` (180000), `ASK_RATE_MAX` (20), `ASK_RATE_WINDOW_MS` (60000), `ASK_DEADLINE_MS` (8000), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `LOG_LEVEL`.
