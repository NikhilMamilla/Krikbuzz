import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bucketOf, scorePrediction, type PredictionBucket } from '@krikbuzz/shared';
import { loadMatch, writeNextBall } from '../src/sim/ballStore';
import { createEventBus } from '../src/sim/eventBus';
import { Simulator } from '../src/sim/simulator';
import type { Delivery } from '../src/sim/rules';
import { newPool } from './hubHelpers';
import { addPrediction, legal, makeMatch, makeUser, noBall, play, predictionsOf, setState, wide } from './predHelpers';

// Deliveries can be scripted per test; when the script is empty the real seeded generator is used.
const script = vi.hoisted(() => ({ queue: [] as Delivery[] }));
vi.mock('../src/sim/outcome', async (orig) => {
  const real = await orig<typeof import('../src/sim/outcome')>();
  return { ...real, generateDelivery: (id: string, seq: number) => script.queue.shift() ?? real.generateDelivery(id, seq) };
});

let pool: pg.Pool;
beforeEach(() => { script.queue.length = 0; }); // a test must never inherit another test's leftover deliveries
beforeAll(async () => {
  pool = newPool(6);
  // A trigger the atomicity test can use to make the settlement part of a ball fail.
  await pool.query(`CREATE OR REPLACE FUNCTION fail_settlement() RETURNS trigger AS $$
    BEGIN IF NEW.match_id LIKE 'failset-%' THEN RAISE EXCEPTION 'injected settlement failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await pool.query('DROP TRIGGER IF EXISTS fail_settlement_trg ON predictions');
  await pool.query('CREATE TRIGGER fail_settlement_trg BEFORE UPDATE ON predictions FOR EACH ROW EXECUTE FUNCTION fail_settlement()');
});
afterAll(async () => {
  await pool.query('DROP TRIGGER IF EXISTS fail_settlement_trg ON predictions');
  await pool.query('DROP FUNCTION IF EXISTS fail_settlement()');
  await pool.end();
});

const BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];
const overRuns = async (matchId: string, over: number) =>
  Number((await pool.query('SELECT COALESCE(SUM(total_runs),0) AS r FROM balls WHERE match_id = $1 AND round = 1 AND innings = 1 AND over_idx = $2', [matchId, over])).rows[0].r);

describe('settlement when an over ends', () => {
  it('scores every bucket against an over with extras: wides and no-balls count, the over needs six legal balls', async () => {
    const m = await makeMatch(pool);
    const users = await Promise.all(BUCKETS.map(() => makeUser(pool)));
    for (const [i, u] of users.entries()) await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: BUCKETS[i]! });
    // wide(1) + 4 + no-ball(2 off the bat, +1) + 1 + 0 + 2 + 0 + 0 = 11 runs, 6 legal balls, 8 deliveries
    script.queue.push(wide(), legal(4), noBall(2), legal(1), legal(0), legal(2), legal(0), legal(0));
    const { info, metas } = await play(pool, m, 8);
    const rows = await Promise.all(users.map((u) => predictionsOf(pool, m.id, u.id)));
    expect(rows.map((r) => r[0]!.points)).toEqual([0, 3, 10]);
    expect(rows.every((r) => r[0]!.status === 'scored' && r[0]!.actual_runs === 11 && r[0]!.settled_at)).toBe(true);
    expect(await overRuns(m.id, 0)).toBe(11);
    expect(metas.map((x) => x.settled)).toEqual([0, 0, 0, 0, 0, 0, 0, 3]);
    expect(info.lastSeq).toBe(8);
  });

  it('stays pending until the sixth LEGAL ball, even after many wides', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '6-10' });
    script.queue.push(wide(), wide(), noBall(), legal(1), legal(1), legal(1), legal(1), legal(1)); // 5 legal balls so far
    const { info } = await play(pool, m, 8);
    expect((await predictionsOf(pool, m.id, u.id))[0]!.status).toBe('pending');
    script.queue.push(legal(1));
    await play(pool, info, 1);
    const p = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect([p.status, p.actual_runs, p.points]).toEqual(['scored', 9, 10]); // 1 + 1 + 1 + six singles
  });

  it.each([[5, 10], [6, 10], [10, 10], [11, 10]])('over of %i runs: the matching bucket gets %i points', async (runs, points) => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    const bucket = bucketOf(runs);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket });
    const balls = [legal(Math.min(runs, 6)), ...(runs > 6 ? [legal(runs - 6)] : []), ...Array(6 - (runs > 6 ? 2 : 1)).fill(legal(0))];
    const rest = runs - balls.reduce((a, b) => a + b.runsBat, 0);
    expect(rest).toBe(0);
    script.queue.push(...balls);
    await play(pool, m, 6);
    const p = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect([p.actual_runs, p.points, p.status]).toEqual([runs, points, 'scored']);
  });

  it('only touches predictions for the over that ended', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '0-5' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 1, bucket: '0-5' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 5, bucket: '0-5' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, round: 1, innings: 2, over: 0, bucket: '0-5' });
    script.queue.push(...Array(6).fill(legal(0)));
    await play(pool, m, 6);
    expect((await predictionsOf(pool, m.id, u.id)).map((p) => `${p.innings}.${p.over_idx}:${p.status}`)).toEqual(['1.0:scored', '1.1:pending', '1.5:pending', '2.0:pending']);
  });

  it('a stale writer changes nothing: no ball, no settlement', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '0-5' });
    script.queue.push(...Array(12).fill(legal(0)));
    const { info: after5 } = await play(pool, m, 5);
    const stale = after5;
    await play(pool, after5, 1); // sixth ball settles
    const settled = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect(await writeNextBall(pool, stale, Date.now())).toBe('conflict'); // replays the sixth ball's seq
    const again = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect(again).toEqual(settled); // same points, same settled_at: settling is idempotent
    expect((await pool.query('SELECT count(*)::int AS n FROM balls WHERE match_id = $1', [m.id])).rows[0].n).toBe(6);
  });

  it('first ball of an over is reported once, including when a wide opens the over', async () => {
    const m = await makeMatch(pool);
    script.queue.push(wide(), legal(0), legal(0), legal(0), legal(0), legal(0), legal(0), legal(0));
    const { metas } = await play(pool, m, 8);
    expect(metas.map((x) => x.firstInOver)).toEqual([true, false, false, false, false, false, false, true]);
  });
});

describe('settlement when an innings ends', () => {
  it('a wicket that makes ten ends the innings mid-over: that over and later overs are void, the next innings is untouched', async () => {
    const m = await setState(pool, await makeMatch(pool), { wickets: 9, legalBalls: 3, runs: 20 }); // over 0, 4th ball
    const u = await makeUser(pool);
    for (const over of [0, 3, 19]) await addPrediction(pool, { userId: u.id, matchId: m.id, over, bucket: '6-10' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, innings: 2, over: 0, bucket: '6-10' });
    script.queue.push(legal(0, true));
    const { metas } = await play(pool, m, 1);
    expect(metas[0]).toMatchObject({ settled: 1, voided: 2 });
    const rows = await predictionsOf(pool, m.id, u.id);
    expect(rows.map((p) => `${p.innings}.${p.over_idx}:${p.status}:${p.points}:${p.actual_runs}`)).toEqual([
      '1.0:void:0:null', '1.3:void:0:null', '1.19:void:0:null', '2.0:pending:null:null',
    ]);
  });

  it('ten wickets on the sixth legal ball: the over is scored, later overs are void', async () => {
    const m = await setState(pool, await makeMatch(pool), { wickets: 9, legalBalls: 5, runs: 30 });
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '0-5' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 4, bucket: '0-5' });
    script.queue.push(legal(0, true));
    await play(pool, m, 1);
    const rows = await predictionsOf(pool, m.id, u.id);
    expect(rows.map((p) => `${p.over_idx}:${p.status}:${p.points}`)).toEqual(['0:scored:10', '4:void:0']);
  });

  it('the 20th over completing scores over 19 and leaves the next innings pending', async () => {
    const m = await setState(pool, await makeMatch(pool), { legalBalls: 119, runs: 150, wickets: 3 });
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 19, bucket: '0-5' });
    await addPrediction(pool, { userId: u.id, matchId: m.id, innings: 2, over: 0, bucket: '0-5' });
    script.queue.push(legal(4));
    await play(pool, m, 1);
    const rows = await predictionsOf(pool, m.id, u.id);
    expect(rows.map((p) => `${p.innings}.${p.over_idx}:${p.status}:${p.points}`)).toEqual(['1.19:scored:10', '2.0:pending:null']);
  });

  it('a whole real innings leaves no pending prediction behind for it, and every result follows the rules', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    for (let over = 0; over < 20; over++) await addPrediction(pool, { userId: u.id, matchId: m.id, over, bucket: BUCKETS[over % 3]! });
    await addPrediction(pool, { userId: u.id, matchId: m.id, innings: 2, over: 0, bucket: '0-5' });
    let info = m;
    for (let i = 0; i < 400 && info.state?.st.innings !== 2; i++) info = (await play(pool, info, 1)).info;
    expect(info.state!.st.innings).toBe(2);
    const rows = await predictionsOf(pool, m.id, u.id);
    expect(rows.filter((p) => p.innings === 1).every((p) => p.status !== 'pending')).toBe(true);
    expect(rows.find((p) => p.innings === 2)!.status).toBe('pending');
    for (const p of rows.filter((x) => x.innings === 1)) {
      const { rows: legalCount } = await pool.query("SELECT count(*) FILTER (WHERE legal)::int AS n, COALESCE(sum(total_runs),0)::int AS r FROM balls WHERE match_id = $1 AND innings = 1 AND over_idx = $2", [m.id, p.over_idx]);
      const complete = legalCount[0].n === 6;
      if (complete) expect([p.status, p.actual_runs, p.points]).toEqual(['scored', legalCount[0].r, scorePrediction(p.bucket as PredictionBucket, legalCount[0].r).points]);
      else expect([p.status, p.actual_runs, p.points]).toEqual(['void', null, 0]);
    }
  });
});

describe('atomicity and restart', () => {
  it('if settlement fails the ball is not written either', async () => {
    const m = await setState(pool, await makeMatch(pool, 'failset'), { legalBalls: 5 });
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '0-5' });
    script.queue.push(legal(1));
    await expect(writeNextBall(pool, m, Date.now())).rejects.toThrow(/injected settlement failure/);
    expect((await pool.query('SELECT count(*)::int AS n FROM balls WHERE match_id = $1', [m.id])).rows[0].n).toBe(0);
    expect((await pool.query('SELECT last_seq FROM matches WHERE id = $1', [m.id])).rows[0].last_seq).toBe(0);
    expect((await predictionsOf(pool, m.id, u.id))[0]!.status).toBe('pending');
  });

  it('a restart in the middle of an over still scores from the sums in the database', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '6-10' });
    script.queue.push(legal(2), legal(2), legal(2));
    await play(pool, m, 3);
    const reloaded = (await loadMatch(pool, m.id))!; // what a new process knows: only what is stored
    script.queue.push(legal(1), legal(0), legal(0));
    await play(pool, reloaded, 3);
    const p = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect([p.actual_runs, p.points]).toEqual([7, 10]);
  });
});

describe('both ball writers settle', () => {
  const sim = (id: string, tickMs: number) => new Simulator({ db: pool, bus: createEventBus(), matchId: id, tickMs, log: { info: () => undefined, warn: () => undefined } });

  it('fire(), the admin path', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '6-10' });
    const s = sim(m.id, 10_000);
    script.queue.push(...Array(6).fill(legal(1)));
    for (let i = 0; i < 6; i++) await s.fire();
    const p = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect([p.status, p.actual_runs, p.points]).toEqual(['scored', 6, 10]);
  });

  it('the simulator loop', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '0-5' });
    const s = sim(m.id, 20);
    script.queue.push(...Array(6).fill(legal(0)));
    s.start();
    for (let waited = 0; waited < 15_000; waited += 25) {
      if ((await predictionsOf(pool, m.id, u.id))[0]!.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await s.stop();
    const p = (await predictionsOf(pool, m.id, u.id))[0]!;
    expect([p.status, p.actual_runs, p.points]).toEqual(['scored', 0, 10]);
  });
});
