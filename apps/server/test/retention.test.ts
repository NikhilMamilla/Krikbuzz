import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkInvariants } from '@krikbuzz/shared';
import { ensureMatch, loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { RETENTION_LOCK, pruneOldBalls, startRetention } from '../src/sim/retention';
import { TEST_DB_URL } from './db';

let pool: pg.Pool;
beforeAll(() => { pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 6 }); });
afterAll(() => pool.end());

async function seeded(n: number): Promise<string> {
  const id = `p-${randomBytes(5).toString('hex')}`;
  await ensureMatch(pool, { id, title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  let info: MatchInfo = (await loadMatch(pool, id))!;
  for (let i = 0; i < n; i++) {
    const r = await writeNextBall(pool, info, Date.now());
    if (r === 'conflict') throw new Error('unexpected conflict');
    info = r.next;
  }
  return id;
}
const age = (id: string, upToSeq: number, days: number) =>
  pool.query(`UPDATE balls SET ts = now() - make_interval(days => $3) WHERE match_id = $1 AND seq <= $2`, [id, upToSeq, days]);

describe('retention', () => {
  it('deletes balls older than 7 days in batches and keeps the rest', async () => {
    const id = await seeded(60);
    await age(id, 40, 8);
    expect(await pruneOldBalls(pool, id, { batch: 7, pauseMs: 0 })).toBe(40);
    const { balls } = await readBalls(pool, id, 0);
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 41));
    expect(await pruneOldBalls(pool, id, { pauseMs: 0 })).toBe(0); // nothing left to prune
  });

  it('keeps balls younger than 7 days', async () => {
    const id = await seeded(10);
    await age(id, 10, 6);
    expect(await pruneOldBalls(pool, id, { pauseMs: 0 })).toBe(0);
    expect((await readBalls(pool, id, 0)).balls).toHaveLength(10);
  });

  it('never deletes the newest ball, even when everything is old', async () => {
    const id = await seeded(15);
    await age(id, 15, 30);
    expect(await pruneOldBalls(pool, id, { pauseMs: 0 })).toBe(14);
    expect((await readBalls(pool, id, 0)).balls.map((b) => b.seq)).toEqual([15]);
  });

  it('what remains is still a valid scoreboard, and the simulator continues the sequence after a prune', async () => {
    const id = await seeded(150); // crosses an innings boundary
    await age(id, 100, 9);
    await pruneOldBalls(pool, id, { pauseMs: 0 });
    let { balls } = await readBalls(pool, id, 0);
    expect(balls[0]!.seq).toBe(101);
    expect(checkInvariants(balls)).toEqual([]); // each row carries its own cumulative score
    let info = (await loadMatch(pool, id))!;
    expect(info.lastSeq).toBe(150);
    for (let i = 0; i < 5; i++) {
      const r = await writeNextBall(pool, info, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
    }
    ({ balls } = await readBalls(pool, id, 0));
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 55 }, (_, i) => i + 101));
    expect(checkInvariants(balls)).toEqual([]);
  });

  it('only prunes the match it is given', async () => {
    const a = await seeded(10);
    const b = await seeded(10);
    await age(a, 10, 20);
    await age(b, 10, 20);
    await pruneOldBalls(pool, a, { pauseMs: 0 });
    expect((await readBalls(pool, a, 0)).balls).toHaveLength(1);
    expect((await readBalls(pool, b, 0)).balls).toHaveLength(10);
  });

  it('does nothing when another instance holds the lock', async () => {
    const id = await seeded(10);
    await age(id, 10, 20);
    const other = await pool.connect();
    try {
      await other.query('SELECT pg_advisory_lock($1)', [RETENTION_LOCK]);
      expect(await pruneOldBalls(pool, id, { pauseMs: 0 })).toBeNull();
      expect((await readBalls(pool, id, 0)).balls).toHaveLength(10);
      await other.query('SELECT pg_advisory_unlock($1)', [RETENTION_LOCK]);
    } finally {
      other.release();
    }
    expect(await pruneOldBalls(pool, id, { pauseMs: 0 })).toBe(9);
  });

  it('does not stop the simulator writing while a prune runs', async () => {
    const id = await seeded(300);
    await age(id, 280, 9);
    let info = (await loadMatch(pool, id))!;
    const prune = pruneOldBalls(pool, id, { batch: 20, pauseMs: 20 });
    let written = 0;
    while (written < 5) {
      const r = await writeNextBall(pool, info, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
      written++;
    }
    expect(await prune).toBe(280);
    expect((await loadMatch(pool, id))!.lastSeq).toBe(305);
  });

  it('the hourly job runs once after its first delay, logs what it pruned and can be stopped', async () => {
    const id = await seeded(12);
    await age(id, 12, 10);
    const msgs: string[] = [];
    const stop = startRetention(pool, id, { info: (_o, m) => msgs.push(m), warn: (_o, m) => msgs.push(m) }, 3_600_000, 30);
    await new Promise((r) => setTimeout(r, 400));
    stop();
    expect(msgs).toContain('pruned old balls');
    expect((await readBalls(pool, id, 0)).balls).toHaveLength(1);
  });
});
