import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { healthDetailsSchema } from '@krikbuzz/shared';
import { loadConfig } from '../src/config';
import { startApp } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => 'done'), sleep(ms).then(() => 'blocked')]);

describe('the ball writer has its own connections', () => {
  it('defaults to a main pool of 5 and a writer pool of 2: 2 x (5 + 2) = 14 clients, within a limit of 15', () => {
    const c = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/d', JWT_SECRET: 'x'.repeat(32) });
    expect([c.DB_POOL_MAX, c.DB_WRITER_POOL_MAX]).toEqual([5, 2]);
  });

  it('writes a ball while every connection of the main pool is busy', async () => {
    const s = await startApp({ DB_POOL_MAX: '1', DB_WRITER_POOL_MAX: '1' });
    app = s.app;
    const held = await app.db.connect(); // the only main connection
    try {
      // control: the main pool really is exhausted, so anything that needed it would wait
      expect(await within(app.db.query('SELECT 1'), 300)).toBe('blocked');
      const fired = app.sim.get('demo').fire();
      expect(await within(fired, 3000)).toBe('done');
      expect((await fired).seq).toBeGreaterThan(0);
      expect(app.writerDb.waitingCount).toBe(0);
    } finally {
      held.release();
    }
  });

  it('reports connection counts of both pools in the health details', async () => {
    const s = await startApp();
    app = s.app;
    await app.sim.get('demo').fire();
    const { pools } = healthDetailsSchema.parse(await (await fetch(`${s.url}/api/health/details`)).json());
    expect(pools.writer.total).toBeGreaterThanOrEqual(1);
    expect(pools.main.waiting).toBe(0);
    expect(pools.writer.waiting).toBe(0);
  });
});
