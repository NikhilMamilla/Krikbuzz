# M1b: auth hardening for the evaluator's load (prompt for the implementation engineer)

## Context
M1 was reviewed and accepted with the changes below. Read `docs/RULES.md` first (binding), then `docs/proposals/M1-review.md` and `docs/DECISION_LOG.md` (D28 to D31 are new). The hidden tests run from one machine against our live link, so one IP will sign up and log in many users in a burst, and two auth settings from M1 would make our own app fail those tests. Fix them before deployment. This is a small milestone; do not build anything else.

## The problems (all verified in the current code)
1. **Per-IP limit is 10 per minute** (`AUTH_RATE_IP_PER_MIN`). An evaluator creating 50 users from one IP gets 429 after the tenth. Wrong for this product.
2. **Per-email failed-login limit is 5 per minute**, and the two test accounts are public. Anyone, or an evaluator's negative tests, can lock them out for a minute.
3. **Hash cost 16384 and queue of 20**: on a 0.1 CPU host 20 concurrent signups took up to 36 s, and a burst of 50 would hit the 503 BUSY path on about 30 requests. A queued request that waits is better than a rejected one.
4. **Seeding runs before `listen`** (see `apps/server/src/main.ts`). At the default cost boot took about 32 s on 0.1 CPU. After a Render sleep the first visitor waits for that. Health must answer as soon as the port is open.

## Scope
1. **Rate limits**: change code defaults to `AUTH_RATE_IP_PER_MIN=600` and `AUTH_RATE_EMAIL_FAILS_PER_MIN=20` (still configurable). Keep the 429 plus `Retry-After` behaviour, keep both limits, and update the tests so they set explicit small values to prove the mechanism works. The real protection against guessing is the hash cost and the per-email limit, so say that in `docs/proposals/` if you disagree.
2. **Hash cost and queue**: measure on the container limited with `--cpus 0.1 --memory 512m`, with the database beside it: one hash, and a burst of 50 concurrent signups followed by 50 concurrent logins, for `SCRYPT_N` 2048, 4096 and 8192. Set the code default to the highest N for which all 100 requests return success (201 and 200, no 503, no 429) and the slowest finishes within 20 s while `/api/health` stays under 3 s. Never go below 2048. Raise `HASH_QUEUE_MAX` default to 200 so requests wait instead of failing, and add a maximum wait: a request that has waited more than 25 s in the queue returns 503 `BUSY` with `Retry-After`. Keep the parameters stored inside each hash string. Add login-time rehash if the stored parameters are weaker than the configured ones, only if it is a few lines and tested; otherwise skip it and say so.
3. **Seeding after listen**: start listening first, then seed in the background. Log success or failure; a seed failure must not crash the server. `/api/health` must answer while seeding runs. Add a test that the server answers health before seeding finishes, and one that the seed still ends up complete and idempotent.
4. **Re-measure boot**: report cold boot time to first successful `/api/health`, and to seeded logins working, at 0.1 CPU.
5. **Docs**: update `.env.example`, README, `docs/TECH_STACK.md` env table, `docs/WALKTHROUGH_NOTES.md` (why these numbers, honest trade-off: weaker than a large server's scrypt settings, parameters are stored per hash so they can be raised), `docs/DEVELOPMENT_LOG.md`, and `docs/proposals/M1-review.md` with the measured numbers.

## Hard rules
Everything in `docs/RULES.md`. Commit frequently: one small commit per step above, each passing typecheck, lint and tests. No attribution lines or tool names anywhere, never `--no-verify`, no secrets, nothing claimed that was not run. Do not touch the API contract or the response shapes.

## Acceptance
- typecheck, lint, test, build all pass (paste results).
- The 50 signups plus 50 logins burst passes at 0.1 CPU with the chosen N: paste the status code counts, slowest and mean time, and memory.
- Server answers `/api/health` before seeding is complete; seeded logins work afterwards.
- No other behaviour changes.

## Report back
1. What changed (commits).
2. Measurements table (N, one hash, burst slowest and mean, memory, boot times).
3. Deviations and decisions for me.
4. Not verified.
5. Suggested next task.
