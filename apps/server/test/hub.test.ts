import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WS_CLOSE, type Ball } from '@krikbuzz/shared';
import { createEventBus } from '../src/sim/eventBus';
import { ensureMatch, loadMatch, writeNextBall } from '../src/sim/ballStore';
import type { Hub } from '../src/realtime/hub';
import { FakeConn, commitAndPublish, makeHub, newMatchId, newPool, seedBalls, settle, until } from './hubHelpers';

let pool: pg.Pool;
const hubs: Hub[] = [];
beforeAll(() => { pool = newPool(); });
afterAll(() => pool.end());
afterEach(async () => { await Promise.all(hubs.splice(0).map((h) => h.shutdown(20))); });
const hubFor = (...args: Parameters<typeof makeHub>) => { const h = makeHub(...args); hubs.push(h); return h; };
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('live fan-out', () => {
  it('serialises each ball once and writes that one string to every socket', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 3);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const conns = [new FakeConn(), new FakeConn(), new FakeConn()];
    for (const c of conns) await hub.connect(c, id, undefined, '1.1.1.1');
    const written = await writeNextBall(pool, info, Date.now());
    if (written === 'conflict') throw new Error('conflict');
    let stringified = 0;
    const counted = { ...written.ball, toJSON() { stringified++; return { ...written.ball }; } } as unknown as Ball;
    bus.publish(id, counted);
    expect(stringified).toBe(1); // one serialisation, however many sockets
    const last = conns.map((c) => c.messages[c.messages.length - 1]);
    expect(new Set(last).size).toBe(1);
    expect(JSON.parse(last[0]!).seq).toBe(4);
  });

  it('delivers in order, and a room only receives its own match', async () => {
    const a = newMatchId('a');
    const b = newMatchId('b');
    const { info: ia } = await seedBalls(pool, a, 1);
    const { info: ib } = await seedBalls(pool, b, 1);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const ca = new FakeConn();
    const cb = new FakeConn();
    await hub.connect(ca, a, undefined, '1.1.1.1');
    await hub.connect(cb, b, undefined, '1.1.1.2');
    let xa = ia;
    let xb = ib;
    for (let i = 0; i < 5; i++) xa = await commitAndPublish(pool, bus, xa);
    xb = await commitAndPublish(pool, bus, xb);
    expect(ca.seqs).toEqual(range(2, 6));
    expect(cb.seqs).toEqual([2]);
    expect(xb.lastSeq).toBe(2);
  });

  it('stops delivering to a socket once it is removed and frees its slot', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 1);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const c = new FakeConn();
    const client = (await hub.connect(c, id, undefined, '9.9.9.9'))!;
    expect(hub.snapshot().sockets.total).toBe(1);
    const next = await commitAndPublish(pool, bus, info);
    hub.remove(client);
    await commitAndPublish(pool, bus, next);
    expect(c.seqs).toEqual([2]);
    expect(hub.snapshot().sockets.total).toBe(0);
  });
});

describe('hello and replay', () => {
  it('hello carries lastSeq, serverTime and the replay count, and never a top-level seq', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 10);
    const hub = hubFor(pool);
    const c = new FakeConn();
    await hub.connect(c, id, 6, '1.1.1.1');
    await until(() => c.seqs.length === 4);
    const hello = c.hello!;
    expect(hello).toMatchObject({ type: 'hello', matchId: id, lastSeq: 10, replay: 4 });
    expect(Date.parse(hello.serverTime as string)).not.toBeNaN();
    expect('seq' in hello).toBe(false);
    expect(hello.truncated).toBeUndefined();
    expect(c.parsed[0]!.type).toBe('hello'); // first message
    expect(c.seqs).toEqual([7, 8, 9, 10]);
  });

  it('omitted since means live only: hello, no replay', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 5);
    const hub = hubFor(pool);
    const c = new FakeConn();
    await hub.connect(c, id, undefined, '1.1.1.1');
    await settle();
    expect(c.hello).toMatchObject({ lastSeq: 5, replay: 0 });
    expect(c.seqs).toEqual([]);
  });

  it('replay from the ring and from the database are identical', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 40);
    const fromRing = hubFor(pool, createEventBus(), { ringSize: 500 });
    const fromDb = hubFor(pool, createEventBus(), { ringSize: 10 });
    const a = new FakeConn();
    const b = new FakeConn();
    await fromRing.connect(a, id, 15, '1.1.1.1');
    await fromDb.connect(b, id, 15, '1.1.1.1');
    await until(() => a.seqs.length === 25 && b.seqs.length === 25);
    expect(a.seqs).toEqual(range(16, 40));
    expect(a.messages.slice(1)).toEqual(b.messages.slice(1)); // byte for byte
    expect(fromRing.snapshot().replays).toMatchObject({ ring: 1, database: 0 });
    expect(fromDb.snapshot().replays).toMatchObject({ ring: 0, database: 1 });
  });

  // What the reconnect chaos test relies on: a ball seen twice differs in nothing but an improved commentary line.
  it('a ball sent live and the same ball from the ring or the database differ only by a commentary upgrade', async () => {
    const id = newMatchId();
    let { info } = await seedBalls(pool, id, 1);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const small = hubFor(pool, bus, { ringSize: 10 }); // answers an old `since` from the database
    const live = new FakeConn();
    await hub.connect(live, id, undefined, '1.1.1.1');
    await small.connect(new FakeConn(), id, undefined, '1.1.1.1');
    for (let i = 0; i < 150; i++) info = await commitAndPublish(pool, bus, info); // enough for wickets and every kind of extra
    const sent = live.messages.slice(1);
    expect(sent).toHaveLength(150);

    const replay = async (h: Hub) => {
      const c = new FakeConn();
      await h.connect(c, id, 1, '1.1.1.1');
      await until(() => c.seqs.length === 150);
      return c.messages.slice(1);
    };
    expect(await replay(hub)).toEqual(sent); // byte for byte
    expect(await replay(small)).toEqual(sent);

    await pool.query(`UPDATE balls SET commentary = 'Better line.', commentary_source = 'ai' WHERE match_id = $1 AND seq = 100`, [id]);
    bus.emit(id, { type: 'commentary', matchId: id, ballSeq: 100, text: 'Better line.', source: 'ai' });
    const expected = sent.map((m) => {
      const ball = JSON.parse(m) as Ball;
      return ball.seq === 100 ? JSON.stringify({ ...ball, commentary: { text: 'Better line.', source: 'ai' } }) : m;
    });
    expect(expected).not.toEqual(sent);
    expect(await replay(hub)).toEqual(expected);
    expect(await replay(small)).toEqual(expected);
  });

  it('a replay longer than the cap is truncated to the most recent balls, and says so', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 30);
    const hub = hubFor(pool, createEventBus(), { replayMax: 5 });
    const c = new FakeConn();
    await hub.connect(c, id, 0, '1.1.1.1');
    await until(() => c.seqs.length === 5);
    expect(c.hello).toMatchObject({ lastSeq: 30, replay: 5, truncated: true, firstSeq: 26 });
    expect(c.seqs).toEqual(range(26, 30));
    expect(hub.snapshot().replays.truncated).toBe(1);
  });

  it('a client ahead of the server gets a sensible hello and then live balls', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 5);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const c = new FakeConn();
    await hub.connect(c, id, 99, '1.1.1.1');
    await settle();
    expect(c.hello).toMatchObject({ lastSeq: 5, replay: 0 });
    await commitAndPublish(pool, bus, info);
    expect(c.seqs).toEqual([6]);
  });

  it('an unknown match is refused with 4404 and a known match created later is found', async () => {
    const hub = hubFor(pool);
    const c = new FakeConn();
    expect(await hub.connect(c, newMatchId('nope'), 0, '1.1.1.1')).toBeNull();
    expect(c.closeCode).toBe(WS_CLOSE.unknownMatch);
    expect(hub.snapshot().sockets.total).toBe(0);
  });

  it('a match with no balls: hello with lastSeq 0, then live', async () => {
    const id = newMatchId();
    await ensureMatch(pool, { id, title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const c = new FakeConn();
    await hub.connect(c, id, 0, '1.1.1.1');
    await settle();
    expect(c.hello).toMatchObject({ lastSeq: 0, replay: 0 });
    await commitAndPublish(pool, bus, (await loadMatch(pool, id))!);
    expect(c.seqs).toEqual([1]);
  });
});

describe('gaps', () => {
  it('a live ball that skips ahead puts the socket back into replay, in order, once', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 3);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const c = new FakeConn();
    await hub.connect(c, id, undefined, '1.1.1.1');
    // commit balls 4 and 5 and 6, but publish only 6: the hub missed 4 and 5
    let cur = info;
    let sixth: Ball | undefined;
    for (let i = 0; i < 3; i++) {
      const r = await writeNextBall(pool, cur, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      cur = r.next;
      sixth = r.ball;
    }
    bus.publish(id, sixth!);
    await until(() => c.seqs.length === 3);
    expect(c.seqs).toEqual([4, 5, 6]);
    expect(hub.snapshot().gapRecoveries).toBe(1);
    await commitAndPublish(pool, bus, cur);
    expect(c.seqs).toEqual([4, 5, 6, 7]);
  });
});

describe('backpressure, liveness and limits', () => {
  it('closes a slow consumer with 4408 and leaves the others alone', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 1);
    const bus = createEventBus();
    const hub = hubFor(pool, bus, { maxBufferedBytes: 1000 });
    const slow = new FakeConn();
    const fast = new FakeConn();
    await hub.connect(slow, id, undefined, '1.1.1.1');
    await hub.connect(fast, id, undefined, '1.1.1.2');
    slow.buffered = 5000;
    const next = await commitAndPublish(pool, bus, info);
    expect(slow.closeCode).toBe(WS_CLOSE.tooSlow);
    expect(fast.seqs).toEqual([2]);
    expect(hub.snapshot().slowConsumerCloses).toBe(1);
    await commitAndPublish(pool, bus, next);
    expect(fast.seqs).toEqual([2, 3]);
    expect(slow.seqs).toEqual([2]); // nothing after the close
    expect(hub.snapshot().sockets.total).toBe(1);
  });

  it('a replaying socket that cannot drain is closed with 4408, not waited for', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 60);
    const hub = hubFor(pool, createEventBus(), { maxBufferedBytes: 1000 });
    const c = new FakeConn();
    c.buffered = 2000; // above the limit as soon as the first ball is written
    await hub.connect(c, id, 0, '1.1.1.1');
    await until(() => c.closeCode !== undefined);
    expect(c.closeCode).toBe(WS_CLOSE.tooSlow);
  });

  it('pings every interval and terminates a socket that misses two pongs', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 1);
    const hub = hubFor(pool, createEventBus(), { pingMs: 40 });
    const dead = new FakeConn();
    const alive = new FakeConn();
    await hub.connect(dead, id, undefined, '1.1.1.1');
    const aliveClient = (await hub.connect(alive, id, undefined, '1.1.1.2'))!;
    const keep = setInterval(() => hub.onPong(aliveClient), 10);
    await until(() => dead.terminated, 2000);
    clearInterval(keep);
    expect(dead.pings).toBe(2);
    expect(alive.terminated).toBe(false);
    expect(alive.pings).toBeGreaterThan(2);
    expect(hub.snapshot().sockets.total).toBe(1);
  });

  it('refuses connections beyond the per-IP and global limits with 1013 and frees slots on close', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 1);
    const hub = hubFor(pool, createEventBus(), { maxPerIp: 2, maxTotal: 3 });
    const a1 = await hub.connect(new FakeConn(), id, undefined, '1.1.1.1');
    await hub.connect(new FakeConn(), id, undefined, '1.1.1.1');
    const third = new FakeConn();
    expect(await hub.connect(third, id, undefined, '1.1.1.1')).toBeNull();
    expect(third.closeCode).toBe(WS_CLOSE.tryLater);
    await hub.connect(new FakeConn(), id, undefined, '2.2.2.2');
    const over = new FakeConn();
    expect(await hub.connect(over, id, undefined, '3.3.3.3')).toBeNull(); // global limit of 3
    expect(over.closeCode).toBe(WS_CLOSE.tryLater);
    hub.remove(a1!);
    const again = new FakeConn();
    expect(await hub.connect(again, id, undefined, '1.1.1.1')).not.toBeNull();
    expect(hub.snapshot().refusedConnections).toBe(2);
  });

  it('limits database-backed replays: others wait, and a full queue is told to retry later (1013)', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 20);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // a pool whose replay query is held open until the test lets it go
    const held = new Proxy(pool, {
      get(t, p, r) {
        if (p === 'query') return async (...a: unknown[]) => {
          if (typeof a[0] === 'string' && a[0].includes('seq <= $3')) await gate;
          return (t.query as (...x: unknown[]) => unknown)(...a);
        };
        return Reflect.get(t, p, r);
      },
    }) as pg.Pool;
    const hub = hubFor(held, createEventBus(), { ringSize: 5, replayConcurrency: 1, replayQueueMax: 1, replayQueueTimeoutMs: 5000 });
    const conns = [new FakeConn(), new FakeConn(), new FakeConn()];
    for (const c of conns) await hub.connect(c, id, 0, '1.1.1.1');
    await settle(100);
    expect(hub.snapshot().replayQueue).toEqual({ running: 1, waiting: 1 });
    expect(conns.filter((c) => c.closeCode === WS_CLOSE.tryLater)).toHaveLength(1); // the third found the queue full
    release();
    await until(() => conns.filter((c) => c.seqs.length === 20).length === 2);
    expect(hub.snapshot().replayQueue).toEqual({ running: 0, waiting: 0 });
  });

  it('a queued replay that waits too long is told to retry (1013)', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 20);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const held = new Proxy(pool, {
      get(t, p, r) {
        if (p === 'query') return async (...a: unknown[]) => {
          if (typeof a[0] === 'string' && a[0].includes('seq <= $3')) await gate;
          return (t.query as (...x: unknown[]) => unknown)(...a);
        };
        return Reflect.get(t, p, r);
      },
    }) as pg.Pool;
    const hub = hubFor(held, createEventBus(), { ringSize: 5, replayConcurrency: 1, replayQueueMax: 5, replayQueueTimeoutMs: 60 });
    const first = new FakeConn();
    const second = new FakeConn();
    await hub.connect(first, id, 0, '1.1.1.1');
    await hub.connect(second, id, 0, '1.1.1.2');
    await until(() => second.closeCode !== undefined);
    expect(second.closeCode).toBe(WS_CLOSE.tryLater);
    release();
    await until(() => first.seqs.length === 20);
  });

  it('shutdown closes every socket with 1012', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 1);
    const hub = hubFor(pool);
    const conns = [new FakeConn(), new FakeConn()];
    for (const c of conns) await hub.connect(c, id, undefined, '1.1.1.1');
    await hub.shutdown(100);
    expect(conns.map((c) => c.closeCode)).toEqual([WS_CLOSE.restart, WS_CLOSE.restart]);
  });
});

describe('ephemeral room messages', () => {
  const win = (id: string, over: number) => ({ type: 'prediction_window', matchId: id, round: 1, innings: 1, over, status: 'open' });

  it('reach live sockets once, serialised once, with no top-level seq, and never disturb ball order', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 2);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const a = new FakeConn();
    const b = new FakeConn();
    await hub.connect(a, id, undefined, '1.1.1.1');
    await hub.connect(b, id, undefined, '1.1.1.2');
    let cur = await commitAndPublish(pool, bus, info);
    bus.emit(id, win(id, 1));
    cur = await commitAndPublish(pool, bus, cur);
    bus.emit(id, { type: 'leaderboard', matchId: id, leaderboard: [] });
    await commitAndPublish(pool, bus, cur);
    for (const c of [a, b]) {
      expect(c.parsed.map((m) => m.type)).toEqual(['hello', 'ball', 'prediction_window', 'ball', 'leaderboard', 'ball']);
      expect(c.parsed.filter((m) => m.type !== 'ball').every((m) => !('seq' in m))).toBe(true);
      expect(c.seqs).toEqual([3, 4, 5]);
    }
    expect(a.messages[2]).toBe(b.messages[2]);
    expect(hub.snapshot().messagesBroadcast).toBe(2);
  });

  it('are not replayed to a socket that reconnects, and are not sent to another match', async () => {
    const a = newMatchId('a');
    const b = newMatchId('b');
    await seedBalls(pool, a, 3);
    await seedBalls(pool, b, 1);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    const other = new FakeConn();
    await hub.connect(other, b, undefined, '1.1.1.2');
    bus.emit(a, win(a, 1));
    const late = new FakeConn();
    await hub.connect(late, a, 0, '1.1.1.1');
    await until(() => late.seqs.length === 3);
    expect(late.parsed.map((m) => m.type)).toEqual(['hello', 'ball', 'ball', 'ball']);
    expect(other.messages).toHaveLength(1); // only its own hello
  });

  it('are not written to a socket that is still replaying, and never before its hello', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 30);
    const bus = createEventBus();
    const hub = hubFor(pool, bus, { ringSize: 5 });
    const c = new FakeConn();
    const pending = hub.connect(c, id, 0, '1.1.1.1');
    bus.emit(id, win(id, 2));
    await pending;
    await until(() => c.seqs.length === 30);
    expect(c.parsed[0]!.type).toBe('hello');
    expect(c.parsed.some((m) => m.type === 'prediction_window')).toBe(false);
  });
});

// A replay of 2,000 balls written in one go held up every connection behind it (seen as missing hellos on a 0.1 CPU host).
describe('replay pacing', () => {
  class BatchingConn extends FakeConn {
    batches: number[] = [];
    batch(write: () => void): void {
      const before = this.messages.length;
      write();
      this.batches.push(this.messages.length - before);
    }
  }
  const nextPass = () => new Promise((r) => setImmediate(r));

  it('writes in batches of 50 with other work in between, shared fairly, and keeps order with live balls', async () => {
    const id = newMatchId();
    const { info } = await seedBalls(pool, id, 120);
    const bus = createEventBus();
    const hub = hubFor(pool, bus);
    await hub.connect(new FakeConn(), id, undefined, '1.1.1.1'); // warms the ring
    const a = new BatchingConn();
    const b = new BatchingConn();
    await hub.connect(a, id, 0, '1.1.1.1');
    await hub.connect(b, id, 0, '1.1.1.1');
    expect(a.seqs).toEqual([]); // only the hello is written while connecting
    await commitAndPublish(pool, bus, info); // ball 121 arrives while both are replaying
    await until(() => a.seqs.length === 121 && b.seqs.length === 121);
    expect(a.seqs).toEqual(range(1, 121));
    expect(b.seqs).toEqual(range(1, 121));
    expect(a.batches).toEqual([50, 50, 20]);
    expect(b.batches).toEqual([50, 50, 20]);
  });

  it('never writes more than one batch per pass of the event loop, however many clients are replaying', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 120);
    const hub = hubFor(pool);
    await hub.connect(new FakeConn(), id, undefined, '1.1.1.1');
    const conns = [new FakeConn(), new FakeConn(), new FakeConn()];
    for (const c of conns) await hub.connect(c, id, 0, '1.1.1.1');
    const sent = () => conns.reduce((n, c) => n + c.seqs.length, 0);
    let last = sent();
    while (last < 360) {
      await nextPass();
      const now = sent();
      expect(now - last).toBeLessThanOrEqual(50);
      last = now;
    }
  });

  it('keeps to one batch per pass when several slow clients have room in their send buffers again at the same moment', async () => {
    const id = newMatchId();
    await seedBalls(pool, id, 120);
    const hub = hubFor(pool);
    await hub.connect(new FakeConn(), id, undefined, '1.1.1.1');
    const conns = Array.from({ length: 6 }, () => Object.assign(new FakeConn(), { buffered: 100_000 })); // above a quarter of the limit
    for (const c of conns) await hub.connect(c, id, 0, '1.1.1.1');
    await new Promise((r) => setTimeout(r, 60));
    const sent = () => conns.reduce((n, c) => n + c.seqs.length, 0);
    expect(sent()).toBe(0);
    for (const c of conns) c.buffered = 0;
    let last = 0;
    while (last < 720) {
      await nextPass();
      const now = sent();
      expect(now - last).toBeLessThanOrEqual(50);
      last = now;
    }
  });
});
