import { Pool } from 'pg';

export function createPool(connectionString: string, max: number): Pool {
  const pool = new Pool({ connectionString, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  // An idle client dropping must not crash the process; the next query reconnects.
  pool.on('error', () => undefined);
  return pool;
}
