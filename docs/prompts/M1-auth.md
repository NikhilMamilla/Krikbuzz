# M1: Auth and roles (prompt for the implementation engineer)

## Context
M0 is done and reviewed. Read `docs/RULES.md` first (binding, overrides this prompt), then `docs/API_CONTRACT.md`, `ARCHITECTURE.md` (auth section), `docs/DECISION_LOG.md` (D24 to D27 are new), `docs/REQUIREMENTS_CHECKLIST.md` (M1.x) and `docs/TESTING_STRATEGY.md`. The scoring weight for auth is 10 points, and the same auth is used by predictions, chat and the admin-only `simulate` endpoint later, so it must be small, correct and easy to explain in a 20-minute walkthrough.

Before coding: run `git status`. Commit the pending documentation changes (decision log update and this prompt) as one commit, message `Record M0 review decisions and add M1 prompt`, after checking `git diff --cached --stat`.

Deployment target is Render free (0.1 CPU, 512 MB) so password hashing must not starve the event loop or the WebSocket work that comes later.

## Objective
A secure signup and login with roles `fan` and `admin` enforced on the server, a reusable auth layer for later milestones, a minimal accessible auth UI, and the seeded test accounts the evaluators need.

## Scope
1. **Passwords**: Node `crypto.scrypt` through the asynchronous API (it runs on the libuv thread pool). Store a self-describing string with algorithm, parameters, salt and hash so parameters can be changed later. Start with N=16384, r=8, p=1, 16-byte random salt, 64-byte key; make them configurable with safe defaults. Compare with `timingSafeEqual`. Put hashing behind a small concurrency limiter (default 2 in flight, a bounded queue; if the queue is full return 503 `BUSY` with `Retry-After`), so a burst of signups cannot starve the process. On login for an unknown email still do the same work against a dummy hash so timing does not reveal which emails exist.
2. **Tokens**: HS256 JWT with `sub` (user id), `role`, `iat`, `exp` (default 7 days, configurable). Use the `jose` library, or hand-roll with `node:crypto` only if you can justify it in the report and test it hard. Verification must pin the algorithm (reject `none` and other algorithms), check expiry, and use `JWT_SECRET` (required, at least 32 characters, in every environment; tests set one).
3. **Endpoints** (exact paths and bodies from `docs/API_CONTRACT.md`):
   - `POST /api/auth/signup {email,password,name}` creates a user with role `fan` always (a `role` field in the body is ignored), returns 201 `{token,user}`.
   - `POST /api/auth/login {email,password}` returns 200 `{token,user}`; wrong email or password both return 401 with the same generic message and code `INVALID_CREDENTIALS`.
   - `GET /api/auth/me` (extra) returns 200 `{user}` for a valid token.
   - `user` is `{id,email,name,role}`; never include the hash or any password field anywhere.
   - Validation with the shared zod schemas: email trimmed, lower-cased, valid, max 254 characters; password 8 to 128 characters; name trimmed, 1 to 60 characters. Invalid input returns 400 `VALIDATION_ERROR` with a readable message. Duplicate email returns 409 `EMAIL_TAKEN` (the unique index on the case-insensitive email column is the real guard; catch the constraint violation, do not rely on read-then-insert).
   - Error body everywhere: `{error:"<message>", code:"<CODE>"}`.
4. **Auth layer for later milestones**:
   - A Fastify decorator or hook that reads `Authorization: Bearer <token>`, verifies it and attaches `request.user = {id, role}`; `requireAuth` returns 401 `UNAUTHORIZED` for missing, malformed, expired or tampered tokens.
   - `requireRole('admin')` returns 403 `FORBIDDEN` for a fan. For admin routes it must re-read the user's role from the database, not trust the token claim alone (so a demoted admin loses access immediately). A token for a user that no longer exists is a 401.
   - Add the admin-only route `POST /api/matches/:id/simulate` now as a guarded stub: 401 without a token, 403 for a fan, and for an admin return 501 `NOT_IMPLEMENTED` until M2. Do not implement the simulator.
5. **Abuse protection**: small in-memory rate limit on signup and login (for example 10 attempts per minute per IP, plus 5 failed logins per minute per email), returning 429 with `Retry-After`. `trustProxy` set from an env variable so the client IP is right behind Render's proxy. Request body size limit small (16 KB) on auth routes. Redact the `authorization` header and any `password` field from logs.
6. **Seeding**: on boot, when `SEED_USERS=true`, idempotently create an admin from `ADMIN_EMAIL`, `ADMIN_PASSWORD` and a fan from `FAN_EMAIL`, `FAN_PASSWORD`. If the user exists, do not reset the password or role unless the env password changed (decide, document, test). Never log the passwords. Update `.env.example` (placeholders only) and the README "Test logins" section with the chosen public test accounts (use clearly fictional addresses such as `admin@krikbuzz.test`; the passwords are public by design, see D27).
7. **Web**: login and signup screens (a single page with two modes is fine), mobile-first, keyboard and screen-reader friendly: real `<label>`s, `autocomplete` attributes, inline errors announced with `aria-live`, focus moved to the first error, visible focus ring, buttons disabled and labelled while loading, loading and error states. Keep the session token in `localStorage` inside try/catch (it may be unavailable), send it as a Bearer header from one small API client module, restore the session on load by calling `/api/auth/me`, clear it on a 401. Header shows the user name and a logout button. No new UI libraries.
8. **Tests** (real Postgres, no database mocks): contract tests for every status code above and the exact response shapes; signup then login round trip; role cannot be escalated by the body; duplicate email with different letter case returns 409; password hash never appears in any response or log line; expired, tampered, wrong-algorithm and `none` tokens are rejected; fan gets 403 and admin passes on the simulate stub; demoted admin is refused with a still-valid token; concurrent signups with the same email create exactly one user; seed is idempotent; rate limit returns 429 with `Retry-After`; hashing limiter returns 503 when saturated. Unit tests for the password module and token module. Add the web checks that are cheap (form validation helpers, API client behaviour) if a test setup is quick; otherwise state it was skipped.
9. **Docs**: update `docs/API_CONTRACT.md` where reality differs (error codes list, `/api/auth/me`), `docs/WALKTHROUGH_NOTES.md` section 7 and the key files table, `docs/DEVELOPMENT_LOG.md`, the README feature status (auth: done only if everything above works), and put any design objections in `docs/proposals/`.

## Out of scope
Matches, simulator, balls, WebSocket logic, predictions, chat, AI, password reset, email verification, OAuth, refresh tokens. Do not add them.

## Hard rules
Everything in `docs/RULES.md`. In particular: no attribution lines or tool names in commits, code or docs; small logical commits (for example: password module, token module, auth routes, auth layer, seeding, rate limit, web screens, tests, docs); never `--no-verify`; never print or commit a secret; do not claim anything works that you did not run; do not weaken a test to pass. Each new dependency needs a one-line reason in the report.

## Acceptance criteria
- `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` pass; paste the real results.
- With the server running against the local Postgres, demonstrate with real HTTP requests (curl or a script, output pasted): signup, duplicate signup 409, login, wrong password 401, `/api/auth/me`, fan calling simulate gets 403, admin gets 501, no token gets 401.
- In the browser (dev server): sign up, log out, log in, reload keeps the session, wrong password shows an accessible error. Report what you actually saw.
- Measure and report the time one hash takes on this machine, and the memory use of 20 concurrent signups, so we can reason about the 0.1 CPU host.
- The README test logins and `.env.example` match the seeded accounts.

## Report back
1. What was implemented (files, commits).
2. Commands run and real results, including failures.
3. Deviations and decisions you need me to approve.
4. Not verified, risks.
5. Objections or improvements.
6. Suggested next task.
