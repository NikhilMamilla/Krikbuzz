# M0 architecture review

Reviewed: ARCHITECTURE.md, TECH_STACK.md, DECISION_LOG.md, API_CONTRACT.md, DEPLOYMENT_GUIDE.md. No blocking objection. Nothing below changes a required endpoint or field name, and nothing delays M1 to M7. The owner decides whether to accept items 1 to 3 (they would add or amend decisions in `docs/DECISION_LOG.md`).

## 1. Database access: plain `pg` plus SQL migrations for now (choice left open by TECH_STACK.md)
- **Problem:** M0 needs only a pool and a migration runner. The risky queries (`FOR UPDATE`, `FOR SHARE`, settlement `UPDATE ... CASE`) are raw SQL whichever library is chosen.
- **Proposal:** M0 uses `pg` and numbered `.sql` files applied by a ~40-line runner (advisory lock, one transaction per file, `schema_migrations` table). Decide on Kysely at the start of M2 when the first typed queries arrive; Drizzle is not recommended because its migration generator would duplicate the hand-written SQL.
- **Trade-offs:** fewer dependencies and everything explainable in the walkthrough; no query typing until a library is added.
- **Risk to mandatory items:** none.

## 2. Schema changes made in `0001_initial_schema.sql` (beyond ARCHITECTURE.md section 2)
Constraints that make the invariant checker's job easier and stop bad rows at the source:
- `CHECK (total_runs = runs_bat + extra_runs)` and `CHECK ((wicket_kind IS NULL) = (dismissed IS NULL))` on `balls`; `inn_wickets` 0..10; `seq > 0`; value lists for `extra_type`, `commentary_source`, match `status`, `innings` (1 or 2).
- `ON DELETE CASCADE` from `balls`, `predictions`, `chat_messages`, `innings_summaries` to `matches`, and from user-owned rows to `users`, so test teardown and a demo reset need one delete.
- `predictions.over_idx` limited to 0..19 (T20). `chat_messages.body` limited to 1..500 characters, matching the API.
- `matches.status` defaults to `scheduled`. Not added: a separate `teams`/`players` table, since the simulator uses fictional names held in code.
- **Risk:** the 20-over limit would need a migration if the format ever changes. Accepted.

## 3. Risks to verify at M0b (first deploy), not changes
- **Supabase connection string on Render:** the direct connection host has been reported as IPv6-only on the free tier (not verified today), and Render's free instances may not reach it. Use the session-mode pooler URL (port 5432 of the pooler host), which supports multi-statement transactions and `FOR UPDATE`. Verify before M1.
- **WebSocket through Render's proxy:** the upgrade path is proven locally and in Docker only. Confirm on Render at M0b; the 25 s protocol ping planned for M3 also keeps idle connections open through the proxy.
- **Cold boot time:** the image runs migrations on every start (an advisory-locked no-op when up to date). Measure boot time on Render; if it matters, skip the check when `schema_migrations` already lists every file.

## 4. Agreed, no change
Fastify plus raw `ws` (the `since` handshake and backpressure need direct socket control; verified that the upgrade works through Fastify and that open sockets must be terminated in a `preClose` hook, otherwise `app.close()` waits forever), single-service layout, scrypt with a concurrency queue, the planned simulator and batched commentary approach. The M0 `hello` message sends `firstSeq: 0, lastSeq: 0` as a stub; M3 fills in real values.
