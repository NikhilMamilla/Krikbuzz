import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';

// From the shell (CI), else the root .env, else the docker-compose Postgres. Only this one variable is taken from .env, so a
// test can never see real keys or the development database.
const envFile = resolve(__dirname, '../../../.env');
const fromFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL_TEST : undefined;
export const TEST_DB_URL = process.env.DATABASE_URL_TEST || fromFile || 'postgres://postgres:postgres@localhost:5433/krikbuzz_test';

export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export async function adminQuery(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: withDatabase(TEST_DB_URL, 'postgres') });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
