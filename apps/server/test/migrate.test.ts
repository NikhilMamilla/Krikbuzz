import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate';
import { TEST_DB_URL, adminQuery, withDatabase } from './db';

const dbName = `krikbuzz_mig_${randomBytes(4).toString('hex')}`;
let pool: pg.Pool;

beforeAll(async () => {
  await adminQuery(`CREATE DATABASE "${dbName}"`);
  pool = new pg.Pool({ connectionString: withDatabase(TEST_DB_URL, dbName), max: 3 });
});
afterAll(async () => {
  await pool.end();
  await adminQuery(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

const tables = async () =>
  (await pool.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1"))
    .rows.map((r) => r.table_name);

describe('migrations', () => {
  it('creates the full schema on an empty database and can be re-run', async () => {
    const first = await migrate(pool);
    expect(first).toEqual(['0001_initial_schema.sql']);
    expect(await tables()).toEqual([
      'balls', 'chat_messages', 'innings_summaries', 'matches', 'predictions', 'push_subscriptions', 'schema_migrations', 'users',
    ]);
    expect(await migrate(pool)).toEqual([]);
    expect(await tables()).toHaveLength(8);
  });

  it('is safe when two boots migrate at once', async () => {
    expect(await Promise.all([migrate(pool), migrate(pool)])).toEqual([[], []]);
  });

  it('enforces the constraints the design relies on', async () => {
    await pool.query("INSERT INTO matches (id, title, team_a, team_b) VALUES ('demo','Demo','A','B')");
    const ball = (seq: number) =>
      pool.query(
        `INSERT INTO balls (match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, total_runs, inn_runs, inn_wickets, inn_legal_balls)
         VALUES ('demo', $1, 1, 1, 0, 1, true, 'a', 'b', 0, 0, 0, 1)`,
        [seq],
      );
    await ball(1);
    await expect(ball(1)).rejects.toThrow(/duplicate key/);
    await pool.query("INSERT INTO users (email, password_hash, name) VALUES ('A@x.co','h','A')");
    await expect(pool.query("INSERT INTO users (email, password_hash, name) VALUES ('a@X.co','h','B')")).rejects.toThrow(/duplicate key/);
    await expect(pool.query("INSERT INTO users (email, password_hash, name, role) VALUES ('c@x.co','h','C','root')")).rejects.toThrow(/check/);
    const uid = (await pool.query<{ id: string }>("SELECT id FROM users LIMIT 1")).rows[0]!.id;
    const predict = () =>
      pool.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket) VALUES ($1,'demo',1,1,3,'0-5')", [uid]);
    await predict();
    await expect(predict()).rejects.toThrow(/duplicate key/);
  });
});

describe('migration fast path', () => {
  it('does not take the advisory lock when every migration is already applied', async () => {
    await migrate(pool); // make sure the schema is complete
    const holder = await pool.connect();
    await holder.query('SELECT pg_advisory_lock($1)', [727_001]); // the lock migrate() would otherwise wait for
    try {
      const result = await Promise.race([migrate(pool), new Promise((r) => setTimeout(() => r('blocked'), 3000))]);
      expect(result).toEqual([]);
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [727_001]);
      holder.release();
    }
  });

  it('still applies everything on a database with no schema_migrations table', async () => {
    const name = `krikbuzz_mig_${randomBytes(4).toString('hex')}`;
    await adminQuery(`CREATE DATABASE "${name}"`);
    const fresh = new pg.Pool({ connectionString: withDatabase(TEST_DB_URL, name), max: 2 });
    try {
      expect(await migrate(fresh)).toEqual(['0001_initial_schema.sql']);
      expect(await migrate(fresh)).toEqual([]);
    } finally {
      await fresh.end();
      await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  });
});
