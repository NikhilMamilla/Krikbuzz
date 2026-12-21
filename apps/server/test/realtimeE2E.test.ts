import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startApp } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

// A real server, the real simulator on a fast tick, 50 real sockets.
describe('end to end fan-out', () => {
  it('50 clients each get one contiguous run of balls, and the first-to-last spread stays under 1 s', async () => {
    const s = await startApp({ SIM_TICK_MS: '80' });
    app = s.app;
    app.sim.startDemo();
    await new Promise((r) => setTimeout(r, 300)); // let a few balls exist before anyone connects
    const arrivals = new Map<number, number[]>();
    const seqs: number[][] = [];
    const sockets = await Promise.all(
      Array.from({ length: 50 }, () => new Promise<WebSocket>((resolve, reject) => {
        const mine: number[] = [];
        seqs.push(mine);
        const ws = new WebSocket(`${s.wsUrl}/ws?matchId=demo`);
        ws.on('message', (d) => {
          const m = JSON.parse(d.toString());
          if (m.type !== 'ball') return;
          mine.push(m.seq);
          (arrivals.get(m.seq) ?? arrivals.set(m.seq, []).get(m.seq)!).push(performance.now());
        });
        ws.on('open', () => resolve(ws));
        ws.on('error', reject);
      })),
    );
    await new Promise((r) => setTimeout(r, 3500));
    await app.sim.stopAll();
    await new Promise((r) => setTimeout(r, 200));
    sockets.forEach((w) => w.close());

    for (const mine of seqs) {
      expect(mine.length).toBeGreaterThan(10);
      mine.forEach((q, i) => expect(q).toBe(mine[0]! + i)); // contiguous, ascending, no duplicates
    }
    const first = Math.max(...seqs.map((m) => m[0]!));
    const last = Math.min(...seqs.map((m) => m[m.length - 1]!));
    expect(last - first).toBeGreaterThan(10);
    let worst = 0;
    for (let q = first; q <= last; q++) {
      const t = arrivals.get(q)!;
      expect(t).toHaveLength(50);
      worst = Math.max(worst, Math.max(...t) - Math.min(...t));
    }
    expect(worst).toBeLessThan(1000);
    const snap = app.hub.snapshot();
    expect(snap.ballsBroadcast).toBeGreaterThan(20);
    expect(snap.broadcastMs.samples).toBeGreaterThan(20);
  }, 30000);
});
