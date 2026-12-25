import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ballsResponseSchema, checkInvariants, matchDetailSchema, matchesResponseSchema, simulateResponseSchema } from '@krikbuzz/shared';
import { ensureMatch, loadMatch } from '../src/sim/ballStore';
import { call, startApp, uniqueEmail } from './helpers';
import { makeMatch } from './predHelpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp()));
afterAll(async () => app.close());

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
async function user(role: 'fan' | 'admin') {
  const res = await call(url, 'POST', '/api/auth/signup', { email: uniqueEmail('m'), password: 'longenough1', name: 'M' });
  if (role === 'admin') await app.db.query("UPDATE users SET role = 'admin' WHERE id = $1", [res.json.user.id]);
  return bearer(res.json.token as string);
}
async function matchWithBalls(n: number): Promise<string> {
  const id = `r-${randomBytes(5).toString('hex')}`;
  await ensureMatch(app.db, { id, title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  for (let i = 0; i < n; i++) await app.sim.get(id).fire();
  return id;
}
const simulate = (id: string, headers?: Record<string, string>, body?: unknown) => call(url, 'POST', `/api/matches/${id}/simulate`, body, headers);

describe('GET /api/matches', () => {
  it('lists matches with a score summary, without a token', async () => {
    const id = await matchWithBalls(8);
    await app.sim.get('demo').fire(); // creates the demo match when missing
    const res = await call(url, 'GET', '/api/matches');
    expect(res.status).toBe(200);
    const { matches } = matchesResponseSchema.parse(res.json);
    expect(matches.map((m) => m.id)).toContain('demo');
    const m = matches.find((x) => x.id === id)!;
    expect(m).toMatchObject({ teamA: 'Harbour Hawks', teamB: 'Ridge Rovers', status: 'live', innings: 1, round: 1, lastSeq: 8 });
    expect(m.score.legalBalls).toBeGreaterThan(0);
    expect(m.score.overs).toMatch(/^\d+\.\d$/);
  });

  it('shows a zero score for a match without balls', async () => {
    const id = `z-${randomBytes(4).toString('hex')}`;
    await ensureMatch(app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    const m = matchesResponseSchema.parse((await call(url, 'GET', '/api/matches')).json).matches.find((x) => x.id === id)!;
    expect(m.score).toEqual({ runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 });
    expect(m.lastSeq).toBe(0);
  });
});

describe('GET /api/matches/:id', () => {
  it('returns the live scoreboard, matching the last ball', async () => {
    const id = await matchWithBalls(10);
    const res = await call(url, 'GET', `/api/matches/${id}`);
    const detail = matchDetailSchema.parse(res.json);
    const last = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=9`)).json).balls[0]!;
    expect(detail).toMatchObject({ id, lastSeq: 10, firstSeq: 1, innings: last.innings, round: last.round });
    expect(detail.score).toEqual(last.score);
  });

  it('404 MATCH_NOT_FOUND for an unknown id', async () => {
    const res = await call(url, 'GET', '/api/matches/nope');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'Match not found', code: 'MATCH_NOT_FOUND' });
  });
});

describe('GET /api/matches/:id/balls', () => {
  it('returns balls strictly after since, ascending, with hasMore and nextSince', async () => {
    const id = await matchWithBalls(30);
    const all = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls`)).json);
    expect(all.balls.map((b) => b.seq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(all).toMatchObject({ hasMore: false, nextSince: 30 });
    expect(checkInvariants(all.balls)).toEqual([]);

    const part = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=25`)).json);
    expect(part.balls.map((b) => b.seq)).toEqual([26, 27, 28, 29, 30]);

    const none = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=30`)).json);
    expect(none).toEqual({ balls: [], hasMore: false, nextSince: 30 });
    const future = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=999`)).json);
    expect(future).toEqual({ balls: [], hasMore: false, nextSince: 999 });
  });

  it('every ball has the contract fields and an increasing integer seq', async () => {
    const id = await matchWithBalls(5);
    const { balls } = (await call(url, 'GET', `/api/matches/${id}/balls`)).json as { balls: Array<Record<string, unknown>> };
    for (const b of balls) {
      expect(Object.keys(b).sort()).toEqual(
        ['ball', 'batter', 'bowler', 'commentary', 'extra', 'innings', 'legal', 'matchId', 'over', 'round', 'runsBat', 'score', 'seq', 'totalRuns', 'ts', 'type', 'wicket'],
      );
      expect(b.type).toBe('ball');
      expect(Number.isInteger(b.seq)).toBe(true);
    }
  });

  it('caps a page at 5,000 balls and reports hasMore and nextSince', async () => {
    const id = `big-${randomBytes(4).toString('hex')}`;
    await ensureMatch(app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    await app.db.query(
      `INSERT INTO balls (match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, runs_bat, total_runs, inn_runs, inn_wickets, inn_legal_balls)
       SELECT $1, g, 1, 1, 0, 1, true, 'a', 'b', 0, 0, 0, 0, 1 FROM generate_series(1, 5003) g`, [id]);
    const first = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=0`)).json);
    expect(first.balls).toHaveLength(5000);
    expect(first).toMatchObject({ hasMore: true, nextSince: 5000 });
    const second = ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=${first.nextSince}`)).json);
    expect(second.balls.map((b) => b.seq)).toEqual([5001, 5002, 5003]);
    expect(second.hasMore).toBe(false);
  });

  it('400 for a non-integer, negative, fractional or oversized since', async () => {
    const id = await matchWithBalls(1);
    for (const bad of ['abc', '-1', '1.5', '1e3', '', '99999999999', '0x10', ' 1']) {
      const res = await call(url, 'GET', `/api/matches/${id}/balls?since=${encodeURIComponent(bad)}`);
      expect(res.status, `since=${bad}`).toBe(400);
      expect(res.json.code).toBe('VALIDATION_ERROR');
    }
  });

  it('404 for an unknown match, 200 empty for a known match without balls', async () => {
    expect((await call(url, 'GET', '/api/matches/nope/balls')).status).toBe(404);
    const id = `e-${randomBytes(4).toString('hex')}`;
    await ensureMatch(app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    const res = await call(url, 'GET', `/api/matches/${id}/balls`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ balls: [], hasMore: false, nextSince: 0 });
  });
});

describe('POST /api/matches/:id/simulate', () => {
  it('401 without a token, 403 for a fan', async () => {
    const id = await matchWithBalls(0);
    expect((await simulate(id)).status).toBe(401);
    expect((await simulate(id, await user('fan'))).status).toBe(403);
  });

  it('fire (the default) writes one ball now and returns it; the sequence continues', async () => {
    const id = await matchWithBalls(2);
    const admin = await user('admin');
    const res = await simulate(id, admin);
    expect(res.status).toBe(200);
    const body = simulateResponseSchema.parse(res.json);
    expect(body).toMatchObject({ ok: true, running: false, lastSeq: 3 });
    expect(body.ball).toMatchObject({ seq: 3, matchId: id });
    const explicit = simulateResponseSchema.parse((await simulate(id, admin, { action: 'fire' })).json);
    expect(explicit.ball!.seq).toBe(4);
  });

  it('start runs the match simulator and stop halts it; both report the state', async () => {
    const id = await matchWithBalls(1);
    const admin = await user('admin');
    expect((await simulate(id, admin, { action: 'start' })).json).toMatchObject({ ok: true, running: true });
    expect((await simulate(id, admin, { action: 'start' })).json).toMatchObject({ ok: true, running: true }); // idempotent
    const stopped = await simulate(id, admin, { action: 'stop' });
    expect(stopped.status).toBe(200);
    expect(stopped.json).toMatchObject({ ok: true, running: false });
  });

  it('stop on demo is 409 DEMO_ALWAYS_LIVE; start on demo is 200', async () => {
    const admin = await user('admin');
    const stop = await simulate('demo', admin, { action: 'stop' });
    expect(stop.status).toBe(409);
    expect(stop.json.code).toBe('DEMO_ALWAYS_LIVE');
    const start = await simulate('demo', admin, { action: 'start' });
    expect(start.status).toBe(200);
    expect(start.json.running).toBe(true);
    await app.sim.get('demo').stop();
  });

  it('404 for an unknown match, 400 for a bad action', async () => {
    const admin = await user('admin');
    for (const action of ['fire', 'start', 'stop']) {
      const res = await simulate('nope', admin, { action });
      expect(res.status, action).toBe(404);
      expect(res.json.code).toBe('MATCH_NOT_FOUND');
    }
    const id = await matchWithBalls(0);
    expect((await simulate(id, admin, { action: 'explode' })).status).toBe(400);
  });

  it('takes 120 calls a minute from one admin, then answers 429 with Retry-After and bowls nothing', async () => {
    const one = await user('admin');
    const { id } = await makeMatch(app.db, 'fast');
    for (let i = 0; i < 119; i++) expect((await simulate(id, one, { action: 'stop' })).status).toBe(200);
    expect((await simulate(id, one)).json).toMatchObject({ lastSeq: 1 }); // the 120th still bowls
    const res = await fetch(`${url}/api/matches/${id}/simulate`, { method: 'POST', headers: one });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many simulate calls, slow down', code: 'RATE_LIMITED' });
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(Number(res.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect((await loadMatch(app.db, id))!.lastSeq).toBe(1);
    expect((await simulate(id, await user('fan'))).status).toBe(403); // the role comes first
    expect((await simulate(id, await user('admin'))).status).toBe(200); // another admin has their own count
  });
});
