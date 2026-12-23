import type { Pool } from 'pg';
import type { Ball } from '@krikbuzz/shared';
import type { LlmClient } from '../llm/client';
import { readBalls, type MatchInfo } from '../sim/ballStore';
import type { EventBus } from '../sim/eventBus';
import type { BallFields } from '../sim/rules';
import type { Logger } from '../sim/simulator';
import { buildRosters } from '../sim/teams';
import { factKey, planBalls } from './plan';
import { commentaryMessages, parseLines } from './prompt';
import { validateLine, type LineReason } from './validate';

// AI commentary (D9, D44). Every ball already has a template line; this service improves on it and can never hold a ball up:
// - lineFor() is what the ball writer calls. It is a lookup in memory: no model call, no database, no waiting.
// - Everything else runs beside the feed. One model call covers a batch of balls that have not been bowled yet, worked
//   out with the same seeded rules the writer uses. When a line comes back after its ball was bowled, the stored row is
//   updated through the main pool and a `commentary` message tells the clients (and the hub's ring) about it.
// - The model is asked only while somebody watches: a WebSocket client is connected, or balls were read over HTTP recently.

export interface CommentaryOptions {
  db: Pool; // the main pool, never the writer's
  bus: EventBus;
  llm: LlmClient;
  log: Logger;
  viewers: (matchId: string) => number; // connected WebSocket clients
  tickMs: number;
  batch?: number; // balls per call
  idleMs?: number; // an HTTP read of balls counts as watching for this long
  deadlineMs?: number;
  providerTimeoutMs?: number;
  now?: () => number;
}

interface Match {
  info: MatchInfo | null; // the match after the newest ball this process wrote
  lines: Map<number, { key: string; text: string }>; // accepted lines for balls that are not bowled yet
  bowled: Map<number, string>; // fact keys of the newest balls, for lines that arrive late
  plannedTo: number; // highest seq asked for
  busy: boolean;
  lastRead: number;
  failures: number;
  retryAt: number;
}

interface Work { seq: number; ball: BallFields; late: boolean }
interface ProviderTally { calls: number; accepted: number; rejected: number; totalMs: number; maxMs: number }

const LATE_BALLS = 8; // newest balls to upgrade when a viewer arrives after a quiet period
const KEEP_BOWLED = 60;
const RETRY_MS = 10_000; // after a failed call; doubles up to RETRY_MAX_MS
const RETRY_MAX_MS = 300_000;

export class CommentaryService {
  private readonly matches = new Map<string, Match>();
  private readonly now: () => number;
  private readonly batch: number;
  private readonly refillAt: number; // ask again when fewer planned balls than this are left
  private readonly providers = new Map<string, ProviderTally>();
  private readonly rejected: Partial<Record<LineReason | 'missing', number>> = {};
  private attached = 0;
  private upgraded = 0;
  private stopped = false;
  private readonly dbWork = new Set<Promise<unknown>>();

  constructor(private readonly o: CommentaryOptions) {
    this.now = o.now ?? Date.now;
    this.batch = o.batch ?? 24;
    // about 20 seconds of play in hand, which is longer than a slow call takes, but at most half a batch
    this.refillAt = Math.max(1, Math.min(Math.floor(this.batch / 2), Math.ceil(20_000 / o.tickMs)));
  }

  // A line for the ball about to be written, or null. Synchronous and memory only.
  lineFor(matchId: string, seq: number, ball: BallFields): string | null {
    const line = this.matches.get(matchId)?.lines.get(seq);
    return line && line.key === factKey(ball) ? line.text : null;
  }

  // Called after a ball is committed and published.
  onBall(ball: Ball, next: MatchInfo): void {
    const m = this.match(ball.matchId);
    const key = factKey(ball as BallFields);
    m.info = next;
    m.bowled.set(ball.seq, key);
    m.bowled.delete(ball.seq - KEEP_BOWLED);
    if (ball.commentary?.source === 'ai') this.attached++;
    else {
      // The line became ready while this ball was on its way to the database.
      const line = m.lines.get(ball.seq);
      if (line?.key === key) this.track(this.upgrade(ball.matchId, [{ seq: ball.seq, text: line.text }]));
    }
    for (const seq of m.lines.keys()) if (seq <= ball.seq) m.lines.delete(seq);
    this.maybeAsk(ball.matchId, m);
  }

  // Somebody opened a socket (read = false) or fetched balls over HTTP (read = true).
  onViewer(matchId: string, read: boolean): void {
    const m = this.matches.get(matchId);
    if (!m) return; // no ball written by this process yet: the first one starts the work
    if (read) m.lastRead = this.now();
    this.maybeAsk(matchId, m);
  }

  // Is anybody following this match? Model calls are made only then.
  watched(matchId: string): boolean {
    return this.o.viewers(matchId) > 0 || this.now() - (this.matches.get(matchId)?.lastRead ?? -Infinity) <= (this.o.idleMs ?? 180_000);
  }

  stats() {
    const providers: Record<string, { calls: number; accepted: number; rejected: number; avgMs: number; maxMs: number }> = {};
    for (const [name, p] of this.providers) {
      providers[name] = { calls: p.calls, accepted: p.accepted, rejected: p.rejected, avgMs: Math.round(p.totalMs / p.calls), maxMs: p.maxMs };
    }
    return { attached: this.attached, upgraded: this.upgraded, rejected: { ...this.rejected }, providers };
  }

  // Waits for database work in progress, so nothing uses the pool after it closes. A model call is not waited for:
  // its answer is dropped.
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.dbWork]);
  }

  private match(id: string): Match {
    let m = this.matches.get(id);
    if (!m) this.matches.set(id, (m = { info: null, lines: new Map(), bowled: new Map(), plannedTo: 0, busy: false, lastRead: -Infinity, failures: 0, retryAt: 0 }));
    return m;
  }

  private maybeAsk(matchId: string, m: Match): void {
    if (this.stopped || m.busy || !m.info || !this.o.llm.configured || this.now() < m.retryAt) return;
    if (!this.watched(matchId)) return;
    if (m.plannedTo - m.info.lastSeq >= this.refillAt) return;
    m.busy = true;
    this.track(this.ask(matchId, m, m.info).finally(() => { m.busy = false; }));
  }

  private track(p: Promise<void>): void {
    p.catch((err: unknown) => this.o.log.warn({ err }, 'commentary failed'));
  }

  private inDb<T>(p: Promise<T>): Promise<T> {
    this.dbWork.add(p);
    const done = () => this.dbWork.delete(p);
    p.then(done, done);
    return p;
  }

  private async ask(matchId: string, m: Match, info: MatchInfo): Promise<void> {
    const work: Work[] = [];
    const fresh = m.plannedTo <= info.lastSeq; // nothing in hand: a viewer has just arrived, or the last call failed
    if (fresh) {
      const { balls } = await this.inDb(readBalls(this.o.db, matchId, Math.max(0, info.lastSeq - Math.min(LATE_BALLS, this.batch >> 1)), LATE_BALLS));
      for (const b of balls) if (b.seq <= info.lastSeq && b.commentary?.source !== 'ai') work.push({ seq: b.seq, ball: b as BallFields, late: true });
    }
    const skip = Math.max(0, m.plannedTo - info.lastSeq);
    const ahead = planBalls(info, skip + this.batch - work.length).slice(skip);
    for (const p of ahead) work.push({ ...p, late: false });

    let result;
    try {
      result = await this.o.llm.complete({
        feature: 'commentary', messages: commentaryMessages(work.map((w) => w.ball)), maxTokens: 100 + work.length * 60, temperature: 0.8,
        deadlineMs: this.o.deadlineMs ?? 30_000, providerTimeoutMs: this.o.providerTimeoutMs ?? 15_000,
      });
    } catch {
      return this.backOff(m); // no provider, no budget, all failed: the balls keep their template lines
    }
    if (this.stopped) return;
    const lines = parseLines(result.text, work.length);
    const tally = this.tally(result.provider);
    tally.calls++;
    tally.totalMs += result.latencyMs;
    tally.maxMs = Math.max(tally.maxMs, result.latencyMs);
    if (!lines) {
      tally.rejected += work.length;
      this.rejected.missing = (this.rejected.missing ?? 0) + work.length;
      return this.backOff(m);
    }
    m.failures = 0;
    m.plannedTo = info.lastSeq + skip + ahead.length;

    const { 1: a, 2: b } = buildRosters(info.teamA, info.teamB);
    const players = [...a.batters, ...b.batters, info.teamA, info.teamB];
    const late: { seq: number; text: string }[] = [];
    work.forEach((w, i) => {
      const raw = lines.get(i + 1);
      const v = raw === undefined ? ({ ok: false, reason: 'missing' } as const) : validateLine(raw, w.ball, players);
      if (!v.ok) {
        tally.rejected++;
        this.rejected[v.reason] = (this.rejected[v.reason] ?? 0) + 1;
        return;
      }
      tally.accepted++;
      const key = factKey(w.ball);
      if (w.late || m.bowled.get(w.seq) === key) late.push({ seq: w.seq, text: v.text });
      else if (!m.bowled.has(w.seq)) m.lines.set(w.seq, { key, text: v.text });
    });
    await this.upgrade(matchId, late);
  }

  private backOff(m: Match): void {
    m.retryAt = this.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.min(m.failures, 5));
    m.failures++;
  }

  private tally(provider: string): ProviderTally {
    let t = this.providers.get(provider);
    if (!t) this.providers.set(provider, (t = { calls: 0, accepted: 0, rejected: 0, totalMs: 0, maxMs: 0 }));
    return t;
  }

  // Updates the stored balls first, then announces, so whatever a client fetches afterwards agrees with the message.
  // Only template lines are replaced: a second instance or a repeated call cannot change a line twice.
  private async upgrade(matchId: string, lines: { seq: number; text: string }[]): Promise<void> {
    if (lines.length === 0) return;
    const { rows } = await this.inDb(this.o.db.query<{ seq: number; commentary: string }>(
      `UPDATE balls b SET commentary = l.text, commentary_source = 'ai'
       FROM unnest($2::int[], $3::text[]) AS l(seq, text)
       WHERE b.match_id = $1 AND b.seq = l.seq AND b.commentary_source IS DISTINCT FROM 'ai' RETURNING b.seq, b.commentary`,
      [matchId, lines.map((l) => l.seq), lines.map((l) => l.text)],
    ));
    this.upgraded += rows.length;
    for (const r of rows.sort((x, y) => x.seq - y.seq)) this.o.bus.emit(matchId, { type: 'commentary', matchId, ballSeq: r.seq, text: r.commentary, source: 'ai' });
  }
}
