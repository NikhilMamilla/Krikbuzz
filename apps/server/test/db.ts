import pg from 'pg';

// Local docker-compose Postgres by default; CI overrides DATABASE_URL_TEST.
export const TEST_DB_URL = process.env.DATABASE_URL_TEST ?? 'postgres://postgres:postgres@localhost:5433/krikbuzz_test';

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
