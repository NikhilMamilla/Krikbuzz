import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { leaderboardResponseSchema, myPredictionsResponseSchema, predictionResponseSchema, predictionWindowResponseSchema } from '@krikbuzz/shared';
import { call, startApp, uniqueEmail } from './helpers';
import { makeMatch, setState, uid } from './predHelpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function boot(extra: Record<string, string> = {}) {
  const s = await startApp({ DB_POOL_MAX: '8', ...extra });
  app = s.app;
  return s;
}
async function fan(url: string, name = uid('Fan')) {
  const r = await call(url, 'POST', '/api/auth/signup', { email: uniqueEmail('p'), password: 'Correct-Horse-9', name });
  expect(r.status).toBe(201);
  return { token: r.json.token as string, id: r.json.user.id as string, name, auth: { authorization: `Bearer ${r.json.token}` } };
}
const predict = (url: string, matchId: string, auth: Record<string, string>, body: unknown) => call(url, 'POST', `/api/matches/${matchId}/predictions`, body, auth);

describe('POST /predictions', () => {
  it('201 with the documented shape; the server derives the round and ignores one sent by the client', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    const r = await predict(s.url, m.id, u.auth, { innings: 1, over: 3, bucket: '6-10', round: 99 });
    expect(r.status).toBe(201);
    const { prediction } = predictionResponseSchema.parse(r.json);
    expect(prediction).toMatchObject({ innings: 1, over: 3, bucket: '6-10', status: 'pending', round: 1 });
    expect(typeof prediction.id).toBe('string');
    const row = (await s.app.db.query('SELECT round, placed_after_seq FROM predictions WHERE match_id = $1', [m.id])).rows[0];
    expect(row).toEqual({ round: 1, placed_after_seq: 0 });
  });

  it('401 without a token or with a bad one', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    expect((await predict(s.url, m.id, {}, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(401);
    expect((await predict(s.url, m.id, { authorization: 'Bearer nope' }, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(401);
    expect((await call(s.url, 'GET', `/api/matches/${m.id}/predictions/me`)).status).toBe(401);
  });

  it('an admin may predict too', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const admin = await s.app.db.query("INSERT INTO users (email, password_hash, name, role) VALUES ($1,'x','Boss','admin') RETURNING id", [uniqueEmail('a')]);
    const token = await s.app.tokens.sign({ id: admin.rows[0].id, role: 'admin' });
    expect((await predict(s.url, m.id, { authorization: `Bearer ${token}` }, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
  });

  it('404 for an unknown match', async () => {
    const s = await boot();
    const u = await fan(s.url);
    const r = await predict(s.url, 'no-such-match', u.auth, { innings: 1, over: 1, bucket: '0-5' });
    expect([r.status, r.json.code]).toEqual([404, 'MATCH_NOT_FOUND']);
    expect((await call(s.url, 'GET', '/api/matches/no-such-match/leaderboard')).status).toBe(404);
    expect((await call(s.url, 'GET', '/api/matches/no-such-match/prediction-window')).status).toBe(404);
    expect((await call(s.url, 'GET', '/api/matches/no-such-match/predictions/me', undefined, u.auth)).status).toBe(404);
  });

  it.each([
    ['bad bucket', { innings: 1, over: 1, bucket: '7-9' }],
    ['over 20', { innings: 1, over: 20, bucket: '0-5' }],
    ['negative over', { innings: 1, over: -1, bucket: '0-5' }],
    ['fractional over', { innings: 1, over: 1.5, bucket: '0-5' }],
    ['over as text', { innings: 1, over: '1', bucket: '0-5' }],
    ['innings 3', { innings: 3, over: 1, bucket: '0-5' }],
    ['missing bucket', { innings: 1, over: 1 }],
    ['empty body', {}],
  ])('400 VALIDATION_ERROR for %s', async (_n, body) => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    const r = await predict(s.url, m.id, u.auth, body);
    expect([r.status, r.json.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('409 ALREADY_PREDICTED on a repeat, and the first prediction stands', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    expect((await predict(s.url, m.id, u.auth, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
    const again = await predict(s.url, m.id, u.auth, { innings: 1, over: 2, bucket: '11+' });
    expect([again.status, again.json.code]).toEqual([409, 'ALREADY_PREDICTED']);
    expect((await s.app.db.query('SELECT bucket FROM predictions WHERE match_id = $1', [m.id])).rows).toEqual([{ bucket: '0-5' }]);
  });

  it('20 parallel identical requests give one 201, nineteen 409 and exactly one row', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    const results = await Promise.all(Array.from({ length: 20 }, () => predict(s.url, m.id, u.auth, { innings: 1, over: 4, bucket: '6-10' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const others = results.filter((r) => r.status !== 201);
    expect(others).toHaveLength(19);
    expect(others.every((r) => r.status === 409 && r.json.code === 'ALREADY_PREDICTED')).toBe(true);
    expect((await s.app.db.query('SELECT count(*)::int AS n FROM predictions WHERE match_id = $1', [m.id])).rows[0].n).toBe(1);
  });

  it('409 PREDICTION_LOCKED for an over that has started or passed; later overs of the innings stay open', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const sim = s.app.sim.get(m.id);
    // Bowl until over 1 has begun. A fixed count is not enough: wides and no-balls can make over 0 take 8 deliveries or more.
    let bowling = 0;
    for (let i = 0; i < 40 && bowling === 0; i++) bowling = (await sim.fire()).over;
    expect(bowling).toBe(1);
    const u = await fan(s.url);
    for (const over of [0, 1]) {
      const r = await predict(s.url, m.id, u.auth, { innings: 1, over, bucket: '0-5' });
      expect([r.status, r.json.code]).toEqual([409, 'PREDICTION_LOCKED']);
    }
    expect((await predict(s.url, m.id, u.auth, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
    expect((await predict(s.url, m.id, u.auth, { innings: 1, over: 19, bucket: '0-5' })).status).toBe(201);
    expect((await s.app.db.query('SELECT count(*)::int AS n FROM predictions WHERE match_id = $1', [m.id])).rows[0].n).toBe(2);
  });

  it('locked once a wide has opened the over, even though no legal ball was bowled', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    // find a seeded match whose first ball is not legal. About 4% of balls are wides or no-balls, so 60 tries missed
    // about 1 run in 12 (0.96^60); 400 tries miss about 1 in 12 million and still stop at the first hit (about 25 on average).
    let id = m.id;
    for (let i = 0; i < 400; i++) {
      const c = await makeMatch(s.app.db, 'wd');
      const b = await s.app.sim.get(c.id).fire();
      if (!b.legal) { id = c.id; break; }
    }
    expect(id).not.toBe(m.id);
    const r = await predict(s.url, id, u.auth, { innings: 1, over: 0, bucket: '0-5' });
    expect([r.status, r.json.code]).toEqual([409, 'PREDICTION_LOCKED']);
  });

  it('409 INNINGS_NOT_ACTIVE for the other innings, until the last over opens over 0 of the next one', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    const other = await predict(s.url, m.id, u.auth, { innings: 2, over: 0, bucket: '0-5' });
    expect([other.status, other.json.code]).toEqual([409, 'INNINGS_NOT_ACTIVE']);
    await setState(s.app.db, m, { legalBalls: 114 }); // over 19 of innings 1
    const ok = await predict(s.url, m.id, u.auth, { innings: 2, over: 0, bucket: '0-5' });
    expect(ok.status).toBe(201);
    expect(ok.json.prediction.round).toBe(1);
    const notYet = await predict(s.url, m.id, u.auth, { innings: 2, over: 1, bucket: '0-5' });
    expect([notYet.status, notYet.json.code]).toEqual([409, 'INNINGS_NOT_ACTIVE']);
  });

  it('after innings 2 the next innings 1 belongs to round + 1', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const u = await fan(s.url);
    await setState(s.app.db, m, { round: 3, innings: 2, legalBalls: 116 });
    const r = await predict(s.url, m.id, u.auth, { innings: 1, over: 0, bucket: '11+' });
    expect(r.status).toBe(201);
    expect(r.json.prediction.round).toBe(4);
    expect((await s.app.db.query('SELECT round, innings, over_idx FROM predictions WHERE match_id = $1', [m.id])).rows).toEqual([{ round: 4, innings: 1, over_idx: 0 }]);
  });

  it('429 RATE_LIMITED with Retry-After after too many requests from one user, counted per user', async () => {
    const s = await boot({ PREDICTION_RATE_PER_MIN: '3' });
    const m = await makeMatch(s.app.db);
    const a = await fan(s.url);
    const b = await fan(s.url);
    for (let over = 0; over < 3; over++) expect((await predict(s.url, m.id, a.auth, { innings: 1, over, bucket: '0-5' })).status).toBe(201);
    const limited = await predict(s.url, m.id, a.auth, { innings: 1, over: 3, bucket: '0-5' });
    expect([limited.status, limited.json.code]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await predict(s.url, m.id, b.auth, { innings: 1, over: 0, bucket: '0-5' })).status).toBe(201);
  });
});

describe('GET predictions/me and prediction-window', () => {
  it('lists only the caller\'s predictions, newest first, at most 50, with the documented fields', async () => {
    const s = await boot({ PREDICTION_RATE_PER_MIN: '1000' });
    const m = await makeMatch(s.app.db);
    const a = await fan(s.url);
    const b = await fan(s.url);
    for (let over = 0; over < 20; over++) await predict(s.url, m.id, a.auth, { innings: 1, over, bucket: '0-5' });
    await predict(s.url, m.id, b.auth, { innings: 1, over: 5, bucket: '11+' });
    const mine = myPredictionsResponseSchema.parse((await call(s.url, 'GET', `/api/matches/${m.id}/predictions/me`, undefined, a.auth)).json).predictions;
    expect(mine).toHaveLength(20);
    expect(mine[0]).toMatchObject({ over: 19, status: 'pending', points: null, actualRuns: null, bucket: '0-5' });
    expect(mine.map((p) => p.over)).toEqual([...Array(20).keys()].reverse());
    const theirs = (await call(s.url, 'GET', `/api/matches/${m.id}/predictions/me`, undefined, b.auth)).json.predictions;
    expect(theirs).toHaveLength(1);
    // 50 cap
    for (let i = 0; i < 40; i++) {
      await s.app.db.query(
        "INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq) VALUES ($1,$2,$3,1,0,'0-5',0)",
        [a.id, m.id, 10 + i],
      );
    }
    expect((await call(s.url, 'GET', `/api/matches/${m.id}/predictions/me`, undefined, a.auth)).json.predictions).toHaveLength(50);
  });

  it('prediction-window reports the next unstarted over, and the next innings during the last over', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    const w0 = predictionWindowResponseSchema.parse((await call(s.url, 'GET', `/api/matches/${m.id}/prediction-window`)).json);
    expect(w0).toMatchObject({ matchId: m.id, round: 1, innings: 1, over: 0, nextInnings: null });
    await s.app.sim.get(m.id).fire();
    const w1 = (await call(s.url, 'GET', `/api/matches/${m.id}/prediction-window`)).json;
    expect(w1).toMatchObject({ round: 1, innings: 1, over: 1 }); // over 0 has begun
    await setState(s.app.db, m, { legalBalls: 116 });
    const w2 = (await call(s.url, 'GET', `/api/matches/${m.id}/prediction-window`)).json;
    expect(w2.over).toBe(19);
    expect(w2.nextInnings).toEqual({ round: 1, innings: 2, over: 0 });
  });
});

describe('GET leaderboard', () => {
  async function seedScores(s: Awaited<ReturnType<typeof boot>>, matchId: string, rows: Array<{ name: string; points: Array<[number, string]>; pending?: boolean }>) {
    for (const r of rows) {
      const u = await fan(s.url, r.name);
      let over = 0;
      for (const [pts, at] of r.points) {
        await s.app.db.query(
          `INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq, status, points, actual_runs, settled_at)
           VALUES ($1,$2,1,1,$3,'0-5',0,'scored',$4,3,$5)`,
          [u.id, matchId, over++, pts, at],
        );
      }
      if (r.pending) await s.app.db.query("INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq) VALUES ($1,$2,1,1,19,'0-5',0)", [u.id, matchId]);
    }
  }

  it('orders by points, then earlier last scoring, then name; lists pending-only users with 0; points equals score', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    await seedScores(s, m.id, [
      { name: 'Zed', points: [[10, '2026-12-21T10:00:00Z'], [10, '2026-12-21T10:05:00Z']] }, // 20, last 10:05
      { name: 'Amy', points: [[10, '2026-12-21T10:01:00Z'], [10, '2026-12-21T10:03:00Z']] }, // 20, last 10:03 -> ahead of Zed
      { name: 'Bob', points: [[3, '2026-12-21T10:00:00Z']] }, // 3
      { name: 'Cat', points: [], pending: true }, // 0
      { name: 'Ann', points: [], pending: true }, // 0, before Cat by name
    ]);
    const body = leaderboardResponseSchema.parse((await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`)).json);
    expect(body.leaderboard.map((r) => [r.rank, r.name, r.points, r.correct, r.adjacent])).toEqual([
      [1, 'Amy', 20, 2, 0], [2, 'Zed', 20, 2, 0], [3, 'Bob', 3, 0, 1], [4, 'Ann', 0, 0, 0], [5, 'Cat', 0, 0, 0],
    ]);
    expect(body.leaderboard.every((r) => r.points === r.score)).toBe(true);
  });

  it('exposes no private fields', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    await seedScores(s, m.id, [{ name: 'Solo', points: [[10, '2026-12-21T10:00:00Z']] }]);
    const r = await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`);
    expect(Object.keys(r.json.leaderboard[0]).sort()).toEqual(['adjacent', 'correct', 'name', 'points', 'rank', 'score', 'userId']);
    expect(r.text).not.toMatch(/@krikbuzz\.test|password|email/i);
  });

  it('limit: default 50, max 100, bad values 400', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    await seedScores(s, m.id, Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, points: [[10 - i, '2026-12-21T10:00:00Z']] as Array<[number, string]> })));
    const get = (q: string) => call(s.url, 'GET', `/api/matches/${m.id}/leaderboard${q}`);
    expect((await get('')).json.leaderboard).toHaveLength(6);
    expect((await get('?limit=2')).json.leaderboard.map((r: { name: string }) => r.name)).toEqual(['P0', 'P1']);
    expect((await get('?limit=1000')).json.leaderboard).toHaveLength(6);
    for (const bad of ['?limit=0', '?limit=-1', '?limit=abc', '?limit=1.5']) expect((await get(bad)).status).toBe(400);
  });

  it('is cached for about a second and dropped on invalidate', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    await seedScores(s, m.id, [{ name: 'One', points: [[10, '2026-12-21T10:00:00Z']] }]);
    const first = (await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`)).json.leaderboard;
    expect(first).toHaveLength(1);
    await seedScores(s, m.id, [{ name: 'Two', points: [[3, '2026-12-21T10:00:00Z']] }]);
    expect((await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`)).json.leaderboard).toHaveLength(1); // cached
    s.app.leaderboard.invalidate(m.id);
    expect((await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`)).json.leaderboard).toHaveLength(2);
  });

  it('a new prediction invalidates the cache, so the new name appears at once', async () => {
    const s = await boot();
    const m = await makeMatch(s.app.db);
    await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`); // caches the empty board
    const u = await fan(s.url, 'Newcomer');
    await predict(s.url, m.id, u.auth, { innings: 1, over: 2, bucket: '0-5' });
    expect((await call(s.url, 'GET', `/api/matches/${m.id}/leaderboard`)).json.leaderboard.map((r: { name: string }) => r.name)).toEqual(['Newcomer']);
  });
});
