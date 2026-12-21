import { boot } from './boot';
import { ConfigError, loadConfig } from './config';

async function main() {
  const config = loadConfig();
  const { app } = await boot(config, { port: config.PORT, host: '0.0.0.0' });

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
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
});
