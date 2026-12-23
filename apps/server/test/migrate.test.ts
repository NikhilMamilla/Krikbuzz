import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../src/db/migrate';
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
    expect(first).toEqual(['0001_initial_schema.sql', '0002_prediction_lock_and_status.sql', '0003_place_prediction_function.sql', '0004_push_throttle.sql']);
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
      pool.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq) VALUES ($1,'demo',1,1,3,'0-5',1)", [uid]);
    await predict();
    await expect(predict()).rejects.toThrow(/duplicate key/);
    await expect(pool.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket) VALUES ($1,'demo',1,1,4,'0-5')", [uid])).rejects.toThrow(/null value/);
    await expect(pool.query("UPDATE predictions SET status = 'won'")).rejects.toThrow(/check/);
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
      expect(await migrate(fresh)).toEqual(['0001_initial_schema.sql', '0002_prediction_lock_and_status.sql', '0003_place_prediction_function.sql', '0004_push_throttle.sql']);
      expect(await migrate(fresh)).toEqual([]);
    } finally {
      await fresh.end();
      await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  });
});

describe('migration 0002 on a database that already has predictions', () => {
  it('keeps old rows: placed_after_seq 0, settled rows become scored, unsettled stay pending', async () => {
    const name = `krikbuzz_mig_${randomBytes(4).toString('hex')}`;
    await adminQuery(`CREATE DATABASE "${name}"`);
    const db = new pg.Pool({ connectionString: withDatabase(TEST_DB_URL, name), max: 2 });
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      copyFileSync(join(MIGRATIONS_DIR, '0001_initial_schema.sql'), join(dir, '0001_initial_schema.sql'));
      await migrate(db, dir);
      await db.query("INSERT INTO matches (id, title, team_a, team_b) VALUES ('demo','Demo','A','B')");
      const { rows } = await db.query<{ id: string }>("INSERT INTO users (email, password_hash, name) VALUES ('a@x.co','h','A') RETURNING id");
      await db.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, points, settled_at) VALUES ($1,'demo',1,1,0,'0-5',10,now())", [rows[0]!.id]);
      await db.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket) VALUES ($1,'demo',1,1,1,'6-10')", [rows[0]!.id]);
      expect(await migrate(db)).toEqual(['0002_prediction_lock_and_status.sql', '0003_place_prediction_function.sql', '0004_push_throttle.sql']);
      const after = await db.query('SELECT over_idx, status, placed_after_seq FROM predictions ORDER BY over_idx');
      expect(after.rows).toEqual([{ over_idx: 0, status: 'scored', placed_after_seq: 0 }, { over_idx: 1, status: 'pending', placed_after_seq: 0 }]);
    } finally {
      await db.end();
      await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  });
});
