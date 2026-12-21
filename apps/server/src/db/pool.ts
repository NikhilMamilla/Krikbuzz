import { Pool } from 'pg';

export function createPool(connectionString: string, max: number): Pool {
  const pool = new Pool({ connectionString, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 60_000 });
  // 60 s: at 0.1 CPU the event loop can stall past 10 s while booting, which crashed the first connect.
  // An idle client dropping must not crash the process; the next query reconnects.
  pool.on('error', () => undefined);
  return pool;
}
