import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { Ball } from '@krikbuzz/shared';
import { Hub, type HubConn, type HubOptions } from '../src/realtime/hub';
import { ensureMatch, loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { createEventBus, type EventBus } from '../src/sim/eventBus';
import { TEST_DB_URL } from './db';

export const quietLog = { info: () => undefined, warn: () => undefined };

export function newPool(max = 8): pg.Pool {
  return new pg.Pool({ connectionString: TEST_DB_URL, max });
}

export const newMatchId = (tag = 'h') => `${tag}-${randomBytes(5).toString('hex')}`;

// A socket that records what it is sent. `buffered` lets a test pretend the send buffer is full.
export class FakeConn implements HubConn {
  messages: string[] = [];
  closeCode: number | undefined;
  terminated = false;
  pings = 0;
  buffered = 0;
  get bufferedAmount(): number {
    return this.buffered;
  }
  send(data: string): void {
    if (this.closeCode === undefined) this.messages.push(data);
  }
  close(code: number): void {
    this.closeCode ??= code;
  }
  terminate(): void {
    this.terminated = true;
    this.closeCode ??= 1006;
  }
  ping(): void {
    this.pings++;
  }
  get parsed(): Array<Record<string, unknown>> {
    return this.messages.map((m) => JSON.parse(m));
  }
  get hello(): Record<string, unknown> | undefined {
    return this.parsed.find((m) => m.type === 'hello');
  }
  get seqs(): number[] {
    return this.parsed.filter((m) => m.type === 'ball').map((m) => m.seq as number);
  }
}

export function makeHub(pool: pg.Pool, bus: EventBus = createEventBus(), over: Partial<HubOptions> = {}): Hub {
  return new Hub({
    db: pool, bus, log: quietLog, ringSize: 500, replayMax: 2000, replayConcurrency: 4, replayQueueMax: 100,
    replayQueueTimeoutMs: 5000, maxBufferedBytes: 262144, maxPerIp: 300, maxTotal: 1500, pingMs: 60_000, ...over,
  });
}

// Writes n real balls (through the simulator's write path) and returns the match state.
export async function seedBalls(pool: pg.Pool, matchId: string, n: number): Promise<{ info: MatchInfo; balls: Ball[] }> {
  await ensureMatch(pool, { id: matchId, title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  let info = (await loadMatch(pool, matchId))!;
  for (let i = 0; i < n; i++) {
    const r = await writeNextBall(pool, info, Date.now());
    if (r === 'conflict') throw new Error('conflict');
    info = r.next;
  }
  return { info, balls: (await readBalls(pool, matchId, 0)).balls };
}

// Commits one more ball and publishes it, like the simulator does (publish only after the commit).
export async function commitAndPublish(pool: pg.Pool, bus: EventBus, info: MatchInfo): Promise<MatchInfo> {
  const r = await writeNextBall(pool, info, Date.now());
  if (r === 'conflict') throw new Error('conflict');
  bus.publish(info.id, r.ball);
  return r.next;
}

export const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}
