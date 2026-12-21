import { loadConfig } from '../config';
import { createPool } from './pool';
import { migrate } from './migrate';

async function main() {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL, 1);
  try {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
