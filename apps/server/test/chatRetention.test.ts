import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAT_KEEP, trimChat } from '../src/chat/store';
import { startRetention } from '../src/sim/retention';
import { TEST_DB_URL } from './db';
import { makeMatch, makeUser } from './predHelpers';

let pool: pg.Pool;
beforeAll(() => { pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 4 }); });
afterAll(() => pool.end());

const fill = (matchId: string, userId: string, n: number) =>
  pool.query(`INSERT INTO chat_messages (match_id, user_id, body) SELECT $1, $2, 'm' || g FROM generate_series(1, $3::int) g`, [matchId, userId, n]);
const bodies = async (matchId: string) => (await pool.query<{ body: string }>('SELECT body FROM chat_messages WHERE match_id = $1 ORDER BY id', [matchId])).rows.map((r) => r.body);

describe('chat retention', () => {
  it('keeps the newest 2,000 messages of a match and deletes the older ones', async () => {
    expect(CHAT_KEEP).toBe(2000);
    const m = await makeMatch(pool, 'ret');
    const u = await makeUser(pool);
    await fill(m.id, u.id, 2050);
    expect(await trimChat(pool, CHAT_KEEP, m.id)).toBe(50);
    const left = await bodies(m.id);
    expect(left).toHaveLength(2000);
    expect(left[0]).toBe('m51');
    expect(left[1999]).toBe('m2050');
  });

  it('trims each match on its own and leaves a quiet match alone', async () => {
    const busy = await makeMatch(pool, 'busy');
    const quiet = await makeMatch(pool, 'quiet');
    const u = await makeUser(pool);
    await fill(busy.id, u.id, 30);
    await fill(quiet.id, u.id, 10);
    await trimChat(pool, 12, busy.id);
    await trimChat(pool, 12, quiet.id);
    expect(await bodies(busy.id)).toEqual(Array.from({ length: 12 }, (_, i) => `m${19 + i}`));
    expect(await bodies(quiet.id)).toHaveLength(10);
    expect(await trimChat(pool, 12, busy.id)).toBe(0);
  });

  it('the hourly job trims chat as well as balls', async () => {
    const m = await makeMatch(pool, 'job');
    const u = await makeUser(pool);
    await fill(m.id, u.id, 2010);
    const stop = startRetention(pool, 'no-such-match', { info: () => undefined, warn: () => undefined }, 3_600_000, 20);
    try {
      const end = Date.now() + 5000;
      while ((await bodies(m.id)).length !== 2000) {
        if (Date.now() > end) throw new Error('the job did not trim in time');
        await new Promise((res) => setTimeout(res, 50));
      }
    } finally {
      stop();
    }
    expect((await bodies(m.id))[0]).toBe('m11');
  });
});
