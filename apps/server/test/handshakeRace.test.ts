import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureMatch, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { createEventBus, type EventBus } from '../src/sim/eventBus';
import type { Hub } from '../src/realtime/hub';
import { FakeConn, makeHub, newMatchId, newPool, until } from './hubHelpers';

// The race the handshake exists to prevent: a ball committed and published while a client is part-way through
// its replay. Many clients connect, disconnect and reconnect with random `since` while a publisher commits and
// publishes balls as fast as it can. Every session must see one contiguous, ascending run with nothing missing.
const ITERATIONS = Number(process.env.RACE_ITERATIONS ?? 1000);
const BATCH = 25;

let pool: pg.Pool;
let buses: EventBus[];
let hubs: Hub[];
beforeAll(() => {
  pool = newPool(10);
  buses = [createEventBus(), createEventBus()];
  // one hub serves replays from the ring, the other mostly from the database
  hubs = [makeHub(pool, buses[0], { ringSize: 500 }), makeHub(pool, buses[1], { ringSize: 4 })];
});
afterAll(async () => {
  await Promise.all(hubs.map((h) => h.shutdown(20)));
  await pool.end();
});

const rnd = (n: number) => Math.floor(Math.random() * n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function session(hub: Hub, matchId: string, since: number, stopAfterMs: number | null, final: number) {
  const conn = new FakeConn();
  const client = await hub.connect(conn, matchId, since, `10.0.0.${rnd(200)}`);
  if (!client) throw new Error(`refused: ${conn.closeCode}`);
  if (stopAfterMs !== null) {
    await sleep(stopAfterMs);
    hub.remove(client);
    conn.close(1000);
  } else {
    await until(() => conn.seqs.length > 0 && conn.seqs[conn.seqs.length - 1] === final || (conn.hello?.lastSeq as number) >= final && (conn.hello?.replay as number) === 0 && final <= (conn.seqs[conn.seqs.length - 1] ?? (conn.hello!.lastSeq as number)), 8000);
  }
  expectWellFormed('session', conn);
  const hello = conn.hello!;
  const startAfter = (hello.lastSeq as number) - (hello.replay as number);
  return { seqs: conn.seqs, startAfter, hello, conn, client };
}

// Ephemeral messages never come before the hello and never carry a seq; balls stay in order around them.
function expectWellFormed(label: string, conn: FakeConn) {
  const msgs = conn.parsed;
  if (msgs[0]?.type !== 'hello') throw new Error(`${label}: first message was ${String(msgs[0]?.type)}`);
  for (const m of msgs.slice(1)) {
    if (m.type === 'ball') continue;
    if ('seq' in m) throw new Error(`${label}: ${String(m.type)} message carried a seq`);
  }
}

function expectContiguous(label: string, seqs: number[], startAfter: number) {
  seqs.forEach((s, i) => {
    if (s !== startAfter + 1 + i) throw new Error(`${label}: seq ${s} at position ${i}, expected ${startAfter + 1 + i} (all: ${seqs.join(',')})`);
  });
}

async function iteration(n: number): Promise<void> {
  const which = n % 2;
  const hub = hubs[which]!;
  const bus = buses[which]!;
  const matchId = newMatchId('race');
  const preload = 5 + rnd(35);
  const published = 8 + rnd(8);
  const final = preload + published;

  await ensureMatch(pool, { id: matchId, title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  await pool.query(
    `INSERT INTO balls (match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, runs_bat, total_runs, inn_runs, inn_wickets, inn_legal_balls)
     SELECT $1, g, 1, 1, 0, 1, true, 'a', 'b', 0, 0, 0, 0, 1 FROM generate_series(1, $2::int) g`,
    [matchId, preload],
  );
  await pool.query('UPDATE matches SET last_seq = $2 WHERE id = $1', [matchId, preload]);

  const publisher = (async () => {
    let info: MatchInfo = { id: matchId, title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers', status: 'live', lastSeq: preload, state: null };
    for (let i = 0; i < published; i++) {
      const r = await writeNextBall(pool, info, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
      bus.publish(matchId, r.ball); // after the commit, as the simulator does
      if (Math.random() < 0.7) bus.emit(matchId, { type: Math.random() < 0.5 ? 'leaderboard' : 'prediction_window', matchId, leaderboard: [] }); // ephemeral messages mixed in
    }
  })();

  const clients = Array.from({ length: 3 }, async (_, k) => {
    await sleep(rnd(25));
    const since = rnd(final + 3);
    const reconnects = k === 0; // one client drops mid-stream and comes back with its last seq
    const first = await session(hub, matchId, since, reconnects ? rnd(30) : null, final);
    expectContiguous(`n${n} c${k} first`, first.seqs, first.startAfter);
    if (!reconnects) {
      expect(first.seqs[first.seqs.length - 1] ?? first.startAfter).toBe(final);
      return;
    }
    const resume = first.seqs.length ? first.seqs[first.seqs.length - 1]! : since;
    const second = await session(hub, matchId, resume, null, final);
    expectContiguous(`n${n} c${k} second`, second.seqs, second.startAfter);
    expect(second.seqs[second.seqs.length - 1] ?? second.startAfter).toBe(final);
    // together the two sessions leave no hole: first run ends where the second begins (when the cap did not cut it)
    if (first.seqs.length) expect(second.startAfter).toBe(first.seqs[first.seqs.length - 1]);
    second.conn.close(1000);
    hub.remove(second.client);
  });

  await Promise.all([publisher, ...clients]);
}

describe('handshake race', () => {
  it(`${ITERATIONS} iterations: replay and live balls never lose, duplicate or reorder a ball`, async () => {
    let done = 0;
    for (let i = 0; i < ITERATIONS; i += BATCH) {
      const count = Math.min(BATCH, ITERATIONS - i);
      await Promise.all(Array.from({ length: count }, (_, k) => iteration(i + k)));
      done += count;
    }
    expect(done).toBe(ITERATIONS);
    const total = hubs.reduce((n, h) => n + h.snapshot().replays.ring + h.snapshot().replays.database, 0);
    expect(total).toBeGreaterThan(0);
    // both paths were exercised: the small ring forced database replays, and gaps never had to repair anything here
    expect(hubs[1]!.snapshot().replays.database).toBeGreaterThan(0);
    expect(hubs[0]!.snapshot().replays.ring).toBeGreaterThan(0);
  }, 900_000);
});
