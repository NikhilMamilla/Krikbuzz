import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { simulatorEnabled, type Config } from './config';
import { migrate } from './db/migrate';
import { seedUsers, type SeedAction } from './seed';

// Migrates, starts listening, and only then seeds in the background, so /api/health answers
// as soon as the port is open (hashing the seed passwords is slow on a tiny CPU).
// `seeded` never rejects: a seed failure is logged and the server keeps running.
// Milliseconds since the process started, so the log shows where boot time goes.
const since = () => ({ sinceProcessStartMs: Math.round(performance.now()) });

export async function boot(
  config: Config,
  listen: { port: number; host: string },
): Promise<{ app: FastifyInstance; seeded: Promise<Record<string, SeedAction> | null> }> {
  const app = buildApp(config);
  app.log.info(since(), 'boot: config loaded');

  if (config.RUN_MIGRATIONS) {
    const applied = await migrate(app.db);
    app.log.info({ applied, ...since() }, 'boot: migrations done');
  }

  await app.listen(listen);
  app.log.info(since(), 'boot: listening');

  if (simulatorEnabled(config)) {
    app.sim.startDemo();
    app.log.info(since(), 'boot: simulator started');
  }

  const seeded = config.SEED_USERS
    ? seedUsers(app.db, app.passwords, config).then(
        (result) => {
          app.log.info({ seeded: result, ...since() }, 'boot: seed done');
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
