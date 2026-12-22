import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkInvariants, type Ball } from '@krikbuzz/shared';
import { AppError } from '../src/errors';
import { ensureMatch, readBalls } from '../src/sim/ballStore';
import { createEventBus } from '../src/sim/eventBus';
import { Simulator, SimulatorManager } from '../src/sim/simulator';
import { TEST_DB_URL } from './db';

let pool: pg.Pool;
beforeAll(() => { pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 8 }); });
afterAll(() => pool.end());
const running: Simulator[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((s) => s.stop())); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs: Array<{ level: string; msg: string }> = [];
const log = { info: (_o: object, msg: string) => logs.push({ level: 'info', msg }), warn: (_o: object, msg: string) => logs.push({ level: 'warn', msg }) };

async function newMatch(): Promise<string> {
  const id = `s-${randomBytes(5).toString('hex')}`;
  await ensureMatch(pool, { id, title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  return id;
}
function sim(matchId: string, tickMs: number, db: pg.Pool = pool, bus = createEventBus()): Simulator {
  const s = new Simulator({ db, bus, matchId, tickMs, log });
  running.push(s);
  return s;
}
const seqs = async (id: string) => (await readBalls(pool, id, 0)).balls.map((b) => b.seq);

describe('simulator', () => {
  it('writes balls on a steady tick, contiguous, and publishes each committed ball in order', async () => {
    const id = await newMatch();
    const bus = createEventBus();
    const seen: Ball[] = [];
    bus.subscribe(id, (b) => seen.push(b));
    const s = sim(id, 60, pool, bus);
    s.start();
    // Count ticks instead of measuring elapsed time: wait for 8 balls (up to 15 s), however slow the machine is.
    for (let waited = 0; seen.length < 8 && waited < 15_000; waited += 20) await sleep(20);
    await s.stop();
    const { balls } = await readBalls(pool, id, 0);
    expect(balls.length).toBeGreaterThanOrEqual(8);
    expect(balls.map((b) => b.seq)).toEqual(balls.map((_, i) => i + 1));
    expect(seen).toEqual(balls); // published exactly what was committed, in order
    // A busy machine can only make gaps longer, never shorter: the overlap rule forbids a ball within 60% of a tick.
    const gaps = balls.slice(1).map((b, i) => Date.parse(b.ts) - Date.parse(balls[i]!.ts));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(30);
  });

  it('stops cleanly: no more balls after stop resolves', async () => {
    const id = await newMatch();
    const s = sim(id, 40);
    s.start();
    await sleep(250);
    await s.stop();
    const n = (await seqs(id)).length;
    await sleep(200);
    expect((await seqs(id)).length).toBe(n);
    expect(s.isRunning).toBe(false);
  });

  it('resumes after a restart from the last stored ball without gaps or resets', async () => {
    const id = await newMatch();
    const first = sim(id, 40);
    first.start();
    await sleep(400);
    await first.stop();
    const before = (await seqs(id)).length;
    const second = sim(id, 40); // a new instance has no memory, as after a deploy
    second.start();
    await sleep(400);
    await second.stop();
    const all = await seqs(id);
    expect(all.length).toBeGreaterThan(before);
    expect(all).toEqual(all.map((_, i) => i + 1));
    expect(checkInvariants((await readBalls(pool, id, 0)).balls)).toEqual([]);
  });

  it('after a long pause it continues at the normal pace, with no catch-up burst', async () => {
    const id = await newMatch();
    const warm = sim(id, 30);
    await warm.fire();
    const hourAgo = Date.now() - 3_600_000;
    await pool.query(`UPDATE matches SET sim_state = jsonb_set(sim_state, '{lastAt}', to_jsonb($2::bigint)) WHERE id = $1`, [id, hourAgo]);
    const s = sim(id, 100);
    s.start();
    await sleep(350);
    await s.stop();
    const n = (await seqs(id)).length;
    expect(n).toBeGreaterThanOrEqual(3); // seq 1 plus a few on cadence
    expect(n).toBeLessThanOrEqual(6);
  });

  it('two simulators on one match do not double the cadence (overlap skip) and never break the sequence', async () => {
    const id = await newMatch();
    const a = sim(id, 100);
    const b = sim(id, 100);
    a.start();
    await sleep(35);
    b.start();
    await sleep(1500);
    await Promise.all([a.stop(), b.stop()]);
    const all = await seqs(id);
    expect(all).toEqual(all.map((_, i) => i + 1));
    expect(all.length).toBeGreaterThanOrEqual(10);
    expect(all.length).toBeLessThanOrEqual(19); // one writer gives about 15; two unprotected writers would give about 30
    expect(checkInvariants((await readBalls(pool, id, 0)).balls)).toEqual([]);
  });

  it('fire writes one extra ball now, in sequence, and publishes it; ticks that follow stay on cadence', async () => {
    const id = await newMatch();
    const bus = createEventBus();
    const seen: number[] = [];
    bus.subscribe(id, (b) => seen.push(b.seq));
    const s = sim(id, 200, pool, bus);
    const b1 = await s.fire();
    const b2 = await s.fire();
    expect([b1.seq, b2.seq]).toEqual([1, 2]);
    expect(seen).toEqual([1, 2]);
    s.start();
    await sleep(100); // the tick sees a ball newer than 60% of the tick and skips
    await s.stop();
    expect((await seqs(id)).length).toBe(2);
  });

  it('fire on an unknown match is a 404', async () => {
    const s = sim('no-such-match', 100);
    await expect(s.fire()).rejects.toMatchObject({ statusCode: 404, code: 'MATCH_NOT_FOUND' });
    expect(new AppError(404, 'MATCH_NOT_FOUND', 'x')).toBeInstanceOf(Error);
  });

  it('survives database errors, backs off, and recovers without losing sequence', async () => {
    const id = await newMatch();
    let failing = true;
    const flaky = new Proxy(pool, {
      get(target, prop, recv) {
        if (prop === 'query') return (...a: unknown[]) => (failing ? Promise.reject(new Error('connection lost')) : (target.query as (...x: unknown[]) => unknown)(...a));
        return Reflect.get(target, prop, recv);
      },
    });
    logs.length = 0;
    const s = sim(id, 30, flaky);
    s.start();
    await sleep(250);
    expect(logs.some((l) => l.level === 'warn')).toBe(true);
    expect(await seqs(id)).toEqual([]);
    failing = false;
    await sleep(2200); // first retry delay is tick * 2^n, here at most about 1 s
    await s.stop();
    const all = await seqs(id);
    expect(all.length).toBeGreaterThan(3);
    expect(all).toEqual(all.map((_, i) => i + 1));
  });

  it('the manager creates the demo match row when it is missing and starts its simulator', async () => {
    await pool.query(`DELETE FROM matches WHERE id = 'demo'`);
    const m = new SimulatorManager({ db: pool, retentionDb: pool, bus: createEventBus(), tickMs: 40, log });
    m.startDemo();
    await sleep(400);
    await m.stopAll();
    const all = await seqs('demo');
    expect(all.length).toBeGreaterThan(3);
    expect(all).toEqual(all.map((_, i) => i + 1));
    expect(m.status('demo').running).toBe(false);
    await pool.query(`DELETE FROM matches WHERE id = 'demo'`);
  });
});
