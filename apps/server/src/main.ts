import { buildApp } from './app';
import { ConfigError, loadConfig } from './config';
import { migrate } from './db/migrate';
import { seedUsers } from './seed';

async function main() {
  const config = loadConfig();
  const app = buildApp(config);

  if (config.RUN_MIGRATIONS) {
    const applied = await migrate(app.db);
    app.log.info({ applied }, 'migrations checked');
  }

  if (config.SEED_USERS) {
    const seeded = await seedUsers(app.db, app.passwords, config);
    app.log.info({ seeded }, 'test users checked');
  }

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref(); // hard stop if close hangs
    app.close().then(
      () => process.exit(0),
      (err) => {
        app.log.error(err, 'error during shutdown');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
});
