import { describe, expect, it } from 'vitest';
import { ReplayLimiter, LimiterRejected } from '../src/realtime/limiter';
import { BallRing } from '../src/realtime/ring';
import { RealtimeStats } from '../src/realtime/stats';

describe('BallRing', () => {
  it('keeps the latest balls, in order, up to its capacity', () => {
    const ring = new BallRing(3);
    for (let i = 1; i <= 5; i++) ring.push(i, `b${i}`);
    expect([ring.firstSeq, ring.lastSeq, ring.size]).toEqual([3, 5, 3]);
    expect(ring.range(3, 5).map((e) => e.json)).toEqual(['b3', 'b4', 'b5']);
  });
  it('covers only ranges fully inside it', () => {
    const ring = new BallRing(10);
    for (let i = 5; i <= 9; i++) ring.push(i, `b${i}`);
    expect(ring.covers(5, 9)).toBe(true);
    expect(ring.covers(6, 8)).toBe(true);
    expect(ring.covers(4, 9)).toBe(false);
    expect(ring.covers(5, 10)).toBe(false);
    expect(new BallRing(2).covers(1, 1)).toBe(false);
    expect(ring.range(7, 8).map((e) => e.seq)).toEqual([7, 8]);
  });
  it('ignores a ball that is not newer, and restarts after a hole', () => {
    const ring = new BallRing(10);
    ring.push(1, 'a');
    ring.push(2, 'b');
    ring.push(2, 'dup');
    ring.push(1, 'old');
    expect(ring.range(1, 2).map((e) => e.json)).toEqual(['a', 'b']);
    ring.push(5, 'hole');
    expect([ring.firstSeq, ring.lastSeq]).toEqual([5, 5]);
    expect(ring.covers(2, 5)).toBe(false);
  });
});

describe('ReplayLimiter', () => {
  it('runs up to max at once, queues the rest in order and releases them as slots free', async () => {
    const l = new ReplayLimiter(2, 5, 1000);
    const a = await l.acquire();
    const b = await l.acquire();
    const order: string[] = [];
    const c = l.acquire().then((r) => { order.push('c'); return r; });
    const d = l.acquire().then((r) => { order.push('d'); return r; });
    await new Promise((r) => setTimeout(r, 20));
    expect([l.active, l.queued, order]).toEqual([2, 2, []]);
    a();
    a(); // releasing twice does nothing extra
    (await c)();
    b();
    (await d)();
    expect(order).toEqual(['c', 'd']);
    expect([l.active, l.queued]).toEqual([0, 0]);
  });
  it('rejects when the queue is full', async () => {
    const l = new ReplayLimiter(1, 1, 1000);
    await l.acquire();
    const waiting = l.acquire();
    await expect(l.acquire()).rejects.toMatchObject({ reason: 'queue_full' });
    waiting.catch(() => undefined);
  });
  it('rejects a waiter after the timeout and leaves the queue clean', async () => {
    const l = new ReplayLimiter(1, 5, 40);
    const held = await l.acquire();
    await expect(l.acquire()).rejects.toBeInstanceOf(LimiterRejected);
    expect(l.queued).toBe(0);
    held();
    await (await l.acquire())();
  });
});

describe('RealtimeStats', () => {
  it('reports percentiles over a rolling window', () => {
    const s = new RealtimeStats();
    expect(s.latency()).toEqual({ p50: 0, p95: 0, max: 0, samples: 0 });
    for (let i = 1; i <= 100; i++) s.recordBroadcastMs(i);
    expect(s.latency()).toEqual({ p50: 51, p95: 96, max: 100, samples: 100 });
    for (let i = 0; i < 600; i++) s.recordBroadcastMs(1);
    expect(s.latency().samples).toBe(500);
    expect(s.latency().max).toBe(1);
  });
});
