import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ballsResponseSchema, scorecardSchema, type Ball, type InningsCard } from '@krikbuzz/shared';
import { buildRosters } from '../src/sim/teams';
import { byHand } from './byHand';
import { call, startApp } from './helpers';
import { makeMatch, play } from './predHelpers';

let app: FastifyInstance; let url: string;
beforeAll(async () => { ({ app, url } = await startApp({ DB_POOL_MAX: '5' })); });
afterAll(() => app.close());

const card = async (id: string) => {
  const r = await call(url, 'GET', `/api/matches/${id}/scorecard`);
  expect(r.status).toBe(200);
  return scorecardSchema.parse(r.json);
};
const ballsOf = async (id: string) => ballsResponseSchema.parse((await call(url, 'GET', `/api/matches/${id}/balls?since=0`)).json).balls;

// Every number of one innings card against a separate count from the public ball list.
function compare(c: InningsCard, all: Ball[]) {
  const balls = all.filter((b) => b.round === c.round && b.innings === c.innings);
  const hand = byHand(balls);
  expect({ runs: c.runs, wickets: c.wickets, balls: c.legalBalls }).toEqual({ runs: hand.runs, wickets: hand.wickets, balls: hand.legal });
  if (balls.length) expect({ overs: c.overs, runRate: c.runRate }).toEqual({ overs: balls.at(-1)!.score.overs, runRate: balls.at(-1)!.score.runRate });
  const faced = c.batting.filter((b) => hand.bat.has(b.name));
  expect(faced).toHaveLength(hand.bat.size);
  const list = buildRosters('Harbour Hawks', 'Ridge Rovers')[c.innings as 1 | 2].batters;
  expect(c.batting.map((b) => b.name)).toEqual(list.slice(0, c.batting.length)); // the order they came in, nobody skipped
  for (const b of faced) {
    expect({ runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, out: b.out, order: 0 }).toEqual({ ...hand.bat.get(b.name), order: 0 });
    expect(b.strikeRate).toBeCloseTo(b.balls ? (100 * b.runs) / b.balls : 0, 1);
  }
  for (const b of c.batting.filter((x) => !hand.bat.has(x.name))) expect(b).toMatchObject({ runs: 0, balls: 0, out: null }); // waiting at the other end
  expect(new Map(c.bowling.map((b) => [b.name, { balls: b.legalBalls, runs: b.runs, wickets: b.wickets }]))).toEqual(hand.bowl);
  for (const b of c.bowling) expect(b.economy).toBeCloseTo(b.legalBalls ? (6 * b.runs) / b.legalBalls : 0, 1);
  expect(c.extras).toEqual(hand.ex);
  expect(c.fallOfWickets.map((w) => [w.wicket, w.player, w.kind, w.runs, w.overs])).toEqual(
    hand.fow.map((w) => [w.wickets, w.player, w.kind, w.runs, `${Math.floor(w.balls / 6)}.${w.balls % 6}`]));
  expect(c.batting.reduce((a, b) => a + b.runs, 0) + c.extras.total).toBe(c.runs); // the card adds up
}

describe('GET /api/matches/:id/scorecard', () => {
  it('equals a separate count of the ball list at many moments, for the current innings and the one before', async () => {
    let info = await makeMatch(app.db, 'sc');
    let both = 0;
    for (let i = 0; i < 16; i++) {
      ({ info } = await play(app.db, info, 41));
      const c = await card(info.id);
      expect(c).toMatchObject({ matchId: info.id, lastSeq: info.lastSeq });
      const st = info.state!.st;
      expect(c.innings[0]).toMatchObject({ round: st.round, innings: st.innings, current: true, team: st.innings === 1 ? 'Harbour Hawks' : 'Ridge Rovers' });
      const balls = await ballsOf(info.id);
      for (const one of c.innings) compare(one, balls);
      if (c.innings[1]) {
        both++;
        expect(c.innings[1]).toMatchObject({ current: false, round: st.innings === 2 ? st.round : st.round - 1, innings: st.innings === 2 ? 1 : 2 });
        const { round, innings, runs, wickets, legalBalls } = c.innings[1];
        const toBeat = innings === 2 ? byHand(balls.filter((b) => b.round === round && b.innings === 1)).runs : Infinity;
        expect(wickets === 10 || legalBalls === 120 || runs > toBeat).toBe(true);
      }
    }
    expect(both).toBeGreaterThan(8);
  }, 60_000);

  it('before the first ball: both openers at the crease, zeros, and no previous innings', async () => {
    const m = await makeMatch(app.db, 'sc');
    const c = await card(m.id);
    expect(c.innings).toHaveLength(1);
    expect(c.innings[0]).toMatchObject({ runs: 0, wickets: 0, overs: '0.0', runRate: 0, bowling: [], fallOfWickets: [] });
    expect(c.innings[0]!.batting.map((b) => [b.name, b.out])).toEqual([['Aarav Menon', null], ['Kabir Rao', null]]);
  });

  it('leaves out a previous innings whose balls are partly gone, instead of showing wrong totals', async () => {
    let info = await makeMatch(app.db, 'sc');
    while (info.state?.st.innings !== 2 || info.state.st.legalBalls < 3) ({ info } = await play(app.db, info, 1));
    await app.db.query('DELETE FROM balls WHERE match_id = $1 AND seq <= 5', [info.id]);
    expect((await card(info.id)).innings.map((i) => i.innings)).toEqual([2]);
  }, 30_000);

  it('works out the lines once per ball, however many fans ask', async () => {
    const m = (await play(app.db, await makeMatch(app.db, 'sc'), 20)).info;
    const spy: string[] = [];
    const real = app.db.query.bind(app.db);
    app.db.query = ((...a: unknown[]) => { spy.push(String(a[0])); return (real as (...x: unknown[]) => unknown)(...a); }) as typeof app.db.query;
    try {
      const cards = await Promise.all(Array.from({ length: 30 }, () => card(m.id)));
      expect(new Set(cards.map((c) => JSON.stringify(c))).size).toBe(1);
    } finally { app.db.query = real as typeof app.db.query; }
    expect(spy.filter((q) => q.includes('FROM balls')).length).toBe(5);
  });

  it('404 for an unknown match, and no token needed', async () => {
    const r = await call(url, 'GET', '/api/matches/nope/scorecard');
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('MATCH_NOT_FOUND');
  });
});
