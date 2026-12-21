# M1 review: auth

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
