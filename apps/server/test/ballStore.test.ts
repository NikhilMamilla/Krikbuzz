import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkInvariants } from '@krikbuzz/shared';
import { ensureMatch, loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { TEST_DB_URL } from './db';

let pool: pg.Pool;
let queries = 0;
beforeAll(() => {
  pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 6 });
  const original = pool.query.bind(pool) as (...a: unknown[]) => unknown;
  (pool as unknown as { query: (...a: unknown[]) => unknown }).query = (...a: unknown[]) => { queries++; return original(...a); };
});
afterAll(() => pool.end());

const newMatch = async (): Promise<string> => {
  const id = `t-${randomBytes(5).toString('hex')}`;
  await ensureMatch(pool, { id, title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  return id;
};

// Writes n balls the way the simulator does: remember the state, reload only after a conflict.
async function writeMany(id: string, n: number, start?: MatchInfo): Promise<MatchInfo> {
  let info = start ?? (await loadMatch(pool, id))!;
  let done = 0;
  while (done < n) {
    const r = await writeNextBall(pool, info, Date.now());
    if (r === 'conflict') { info = (await loadMatch(pool, id))!; continue; }
    info = r.next;
    done++;
  }
  return info;
}

describe('ball write path', () => {
  it('writes contiguous balls from seq 1 and the stored data passes the invariant checker', async () => {
    const id = await newMatch();
    await writeMany(id, 400); // covers more than three innings
    const { balls, hasMore } = await readBalls(pool, id, 0);
    expect(hasMore).toBe(false);
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 400 }, (_, i) => i + 1));
    expect(checkInvariants(balls)).toEqual([]);
    expect(balls[0]).toMatchObject({ round: 1, innings: 1, over: 0 });
    expect(new Set(balls.map((b) => `${b.round}:${b.innings}`)).size).toBeGreaterThanOrEqual(3);
  });

  it('uses one query per ball once the state is remembered', async () => {
    const id = await newMatch();
    const info = await writeMany(id, 1);
    queries = 0;
    await writeMany(id, 25, info);
    expect(queries).toBe(25);
  });

  it('the matches row mirrors the last ball', async () => {
    const id = await newMatch();
    const info = await writeMany(id, 7);
    const m = (await loadMatch(pool, id))!;
    expect(m.lastSeq).toBe(7);
    expect(m.state!.last!.score).toEqual((await readBalls(pool, id, 6)).balls[0]!.score);
    expect(info.lastSeq).toBe(7);
    const row = (await pool.query('SELECT round, innings, status FROM matches WHERE id=$1', [id])).rows[0];
    expect(row).toEqual({ round: 1, innings: 1, status: 'live' });
  });

  it('a stale writer inserts nothing and is told to reload', async () => {
    const id = await newMatch();
    const stale = await writeMany(id, 3);
    await writeMany(id, 1); // someone else writes seq 4
    expect(await writeNextBall(pool, stale, Date.now())).toBe('conflict');
    expect((await readBalls(pool, id, 0)).balls).toHaveLength(4);
  });

  it('two writers racing on one match still produce contiguous unique seqs', async () => {
    const id = await newMatch();
    await Promise.all([writeMany(id, 60), writeMany(id, 60), writeMany(id, 60)]);
    const { balls } = await readBalls(pool, id, 0);
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 180 }, (_, i) => i + 1));
    expect(checkInvariants(balls)).toEqual([]);
  });

  it('the database refuses a duplicate (match, seq) even if the compare-and-set were bypassed', async () => {
    const id = await newMatch();
    await writeMany(id, 2);
    await expect(
      pool.query(
        `INSERT INTO balls (match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, runs_bat, total_runs, inn_runs, inn_wickets, inn_legal_balls)
         VALUES ($1, 2, 1, 1, 0, 2, true, 'a', 'b', 0, 0, 0, 0, 2)`, [id]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('readBalls honours since, ascending order and the page limit', async () => {
    const id = await newMatch();
    await writeMany(id, 20);
    const page = await readBalls(pool, id, 5, 10);
    expect(page.balls.map((b) => b.seq)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(page.hasMore).toBe(true);
    const rest = await readBalls(pool, id, 15, 10);
    expect(rest.balls).toHaveLength(5);
    expect(rest.hasMore).toBe(false);
    expect((await readBalls(pool, id, 20)).balls).toEqual([]);
  });
});
