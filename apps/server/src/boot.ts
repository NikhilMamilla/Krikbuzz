import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import type { Config } from './config';
import { migrate } from './db/migrate';
import { seedUsers, type SeedAction } from './seed';

// Migrates, starts listening, and only then seeds in the background, so /api/health answers
// as soon as the port is open (hashing the seed passwords is slow on a tiny CPU).
// `seeded` never rejects: a seed failure is logged and the server keeps running.
export async function boot(
  config: Config,
  listen: { port: number; host: string },
): Promise<{ app: FastifyInstance; seeded: Promise<Record<string, SeedAction> | null> }> {
  const app = buildApp(config);

  if (config.RUN_MIGRATIONS) {
    const applied = await migrate(app.db);
    app.log.info({ applied }, 'migrations checked');
  }

  await app.listen(listen);

  const seeded = config.SEED_USERS
    ? seedUsers(app.db, app.passwords, config).then(
        (result) => {
          app.log.info({ seeded: result }, 'test users checked');
          return result;
        },
        (err: unknown) => {
          app.log.error({ err }, 'seeding test users failed; the server keeps running');
          return null;
        },
      )
    : Promise.resolve(null);

  return { app, seeded };
}
