# M1 review: auth

> Update after M1b (decisions D29 to D31): items 1 and 2 below were acted on. See the section "M1b measurements" at the end for the final numbers and the values now in the code.

No blocking objection. Items 1 and 2 need an owner decision; the rest are notes. Nothing changes a required endpoint or field name.

## 1. Hash cost on the 0.1 CPU host (decision needed)
Measured with the Docker image limited to `--cpus 0.1 --memory 512m` (the Render free profile), Postgres on the same machine, so network latency is optimistic.

| | Local machine, no limit | 0.1 CPU, N=16384 (default) | 0.1 CPU, N=4096 |
|---|---|---|---|
| One hash | 157 / 194 / 297 ms (min / median / max of 7) | 1.7 to 2.6 s per login or signup | 0.14 to 0.42 s |
| 20 concurrent signups | not measured | all 201; slowest 36.2 s, mean 23.5 s | all 201; slowest 14.0 s, mean 7.7 s |
| `/api/health` during the burst | | 200 in 2.9 s (event loop was not starved) | not measured |
| Memory | | 47 MiB idle, 81 MiB at the end of the burst | not measured |
| Boot to first healthy response (migrate, seed 2 users) | | about 32 s | not measured |

- **Problem:** at N=16384 a login costs about 2 s of the whole CPU, and an evaluator script that signs up 20 or more users at once will see 20 to 36 s responses and may time out. Memory is fine (scrypt needs 16 MiB per hash, 2 at a time).
- **Proposal:** deploy with `SCRYPT_N=4096` (environment setting, no code change). Every hash stores its own parameters, so the value can be raised later and old hashes keep verifying. Keep the code default at 16384.
- **Trade-off:** N=4096 is below common recommendations (OWASP suggests N=2^17 for scrypt); it is a deliberate concession to a 0.1 CPU host and the accounts protect nothing but a demo.
- **Risk to mandatory items:** at the default, auth tests under concurrency may time out on the live link. At 4096 they should not.
- The limiter (2 running, 20 waiting, then 503 `BUSY`) is what keeps `/api/health` and later WebSocket work responsive; a burst above 22 simultaneous hashes gets 503 instead of unbounded memory growth.

## 2. Per-email failed-login limit can lock a victim out for a minute
Five failures per minute per email gives brute-force protection but lets anyone block a known email's logins until the window slides. Accepted because it is short and the alternative is unlimited guessing; the per-IP limit alone would not stop a distributed guess. A smarter scheme (limit per email and IP pair, or CAPTCHA) is out of scope. The seeded public accounts could be locked out by a visitor the same way during evaluation; if that worries you, raise `AUTH_RATE_EMAIL_FAILS_PER_MIN` on the live host.

## 3. Notes
- **In-memory limits** are per instance and reset on restart; correct for the single-instance deployment (D12).
- **Stateless tokens:** logout only clears the browser copy; a token stays valid until it expires (7 days). Admin routes re-check the role in the database, but `requireAuth` alone (used by `/me` and, later, predictions and chat) does not check that the user still exists, except `/me` which does. A later milestone that writes rows referencing the user gets a foreign-key error instead of a 401 for a deleted user; acceptable because users are never deleted by the app.
- **Token storage:** the web client keeps the token in `localStorage` (as the prompt asks), so an XSS bug would expose it. An httpOnly cookie would need CSRF handling and would not match the required Bearer scheme.
- **`jose` 5 instead of 6:** version 6 is ESM only and does not type-check from this CommonJS server.
- **`JWT_SECRET` is now required in every environment** (it was production-only after M0). Tests set one.
- **Seeding rule:** an existing seeded account is untouched unless the configured password stopped matching, in which case password and role are reset. Consequence: demoting the seeded admin by hand sticks until the env password is changed.
- **API validation messages** are zod's wording (for example "Too small: expected string to have >=8 characters"). The web form shows friendlier text from the same schemas. Rewording the API messages is cheap if the owner wants it.

## M1b measurements (final)
Image limited to `--cpus 0.1 --memory 512m`, Postgres beside it on the same Docker host, default rate limits, burst = 50 concurrent signups, then the same 50 users logging in concurrently, node client on the host. The first three rows ran while the machine was busy right after an image build; the rest ran on a quiet machine. The spread between runs is large, so the table shows every run.

| N | One seeded login | 50 signups: slowest / mean | 50 logins: slowest / mean | Statuses | Health max | Peak memory | Boot to health / to seeded login |
|---|---|---|---|---|---|---|---|
| 2048 (busy machine) | 0.30 s | 20.5 s / 12.9 s | 15.9 s / 9.5 s | all 201 and 200 | 1.22 s | 42 MiB | 215.6 s / 216.2 s |
| 4096 (busy machine) | 0.57 s | 30.3 s / 16.9 s | 27.8 s / 16.5 s | all 201 and 200 | 1.88 s | 44 MiB | 74.2 s / 77.8 s |
| 8192 (busy machine) | 0.89 s | 35.5 s / 25.1 s | 29.3 s / 17.4 s | 34 x 201, 16 x 503; 17 x 200, 33 x 500 | 5.10 s | 60 MiB | 54.5 s / 57.8 s |
| 2048 (quiet) | 0.23 s | 11.0 s / 6.9 s | 9.3 s / 5.7 s | all 201 and 200 | 0.80 s | 39 MiB | 43.9 s / 44.3 s |
| 2048 (quiet) | 0.20 s | 10.0 s / 6.2 s | 8.8 s / 5.3 s | all 201 and 200 | 1.38 s | 39 MiB | 22.0 s / 22.5 s |
| 4096 (quiet) | 0.40 s | 17.0 s / 10.3 s | 15.1 s / 8.5 s | all 201 and 200 | 1.08 s | 43 MiB | 20.4 s / 21.0 s |
| 4096 (quiet) | 0.55 s | 22.0 s / 12.4 s | 18.8 s / 10.3 s | all 201 and 200 | 0.89 s | 43 MiB | 28.2 s / 30.4 s |
| 8192 (quiet) | 0.73 s | 27.4 s / 14.8 s | 30.5 s / 16.3 s | all 201 and 200 | 1.56 s | 52 MiB | 21.5 s / 24.1 s |
| 2048, final code (quiet) | 0.19 s | 11.0 s / 6.8 s | 9.0 s / 5.3 s | all 201 and 200 | 0.79 s | 43 MiB | 40.8 s / 41.3 s |
| 2048, final code (quiet) | 0.28 s | 10.1 s / 6.2 s | 8.7 s / 5.3 s | all 201 and 200 | 0.89 s | 39 MiB | 20.5 s / 20.9 s |

- **Chosen default: N=2048** (also the floor). It is the only value that met "all 100 succeed, slowest within 20 s, health under 3 s" in every quiet run; 4096 passed once (17.0 s) and failed once (22.0 s). The one 20.5 s result at 2048 was on the busy machine.
- **8192 on the busy machine produced 33 HTTP 500 responses on login** (and 16 x 503 on signup). I did not capture the server log for that run and could not reproduce it on the quiet machine (0 error-level log lines in every later run). Likely cause: with the CPU starved, a database call timed out; this is unverified. It is one more reason not to go above 2048 on this host.
- **Boot to first `/api/health` is 20 to 44 s on a quiet machine** even though seeding no longer blocks it: at 0.1 CPU the Node start and the migration check dominate. Seeded logins work 0.4 to 3 s after health. The 215 s outlier was the busy machine. Migrations still run before the port opens; opening the port first would shorten the time to health but means the app answers while the schema may be missing, so I did not do it.
- Throughput is bound by CPU, not by the limiter: concurrency 2 gives nothing on 0.1 CPU. Lowering scrypt `r` below 8 would cut cost further without going under N=2048; not done, since the prompt fixed only N.
- Queue: with 200 slots and a 25 s wait, a burst of 100 simultaneous hashes at N=2048 finishes inside 25 s; a burst much larger than that starts returning 503 `BUSY` with `Retry-After`.
- Disagreement noted, none blocking: with 600 attempts per minute per IP the per-IP limit is a loose backstop. Guessing is limited by the per-email limit (20 failures per minute) and the hash cost.
