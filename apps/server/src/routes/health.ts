import type { FastifyInstance } from 'fastify';
import { PATHS } from '@krikbuzz/shared';

async function databaseUp(app: FastifyInstance): Promise<boolean> {
  try {
    await Promise.race([
      app.db.query('SELECT 1'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000).unref()),
    ]);
    return true;
  } catch {
    return false;
  }
}

export function registerHealthRoutes(app: FastifyInstance): void {
  // Must stay exactly {"status":"ok"} and must not touch the database (host health check).
  app.get(PATHS.health, async () => ({ status: 'ok' }));

  app.get(PATHS.healthDetails, async () => {
    const db = await databaseUp(app);
    return { status: db ? 'ok' : 'degraded', database: db ? 'ok' : 'down', simulator: { status: 'stub' } };
  });
}
