import pg from 'pg';
import { migrate } from '../src/db/migrate';
import { TEST_DB_URL, adminQuery, withDatabase } from './db';

// Creates the shared test database if missing, then migrates it.
export default async function setup(): Promise<void> {
  const name = new URL(TEST_DB_URL).pathname.slice(1);
  const admin = new pg.Client({ connectionString: withDatabase(TEST_DB_URL, 'postgres') });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(`Cannot reach test Postgres (set DATABASE_URL_TEST or run "docker compose up -d db"): ${(err as Error).message}`, { cause: err });
  }
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  await admin.end();
  if (exists.rowCount === 0) await adminQuery(`CREATE DATABASE "${name}"`);

  const pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 1 });
  await migrate(pool);
  await pool.end();
}
