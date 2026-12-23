import type { Pool } from 'pg';
import type { Ball } from '@krikbuzz/shared';
import { AppError } from '../errors';
import { ensureMatch, loadMatch, writeNextBall, type LineLookup, type MatchInfo, type WriteMeta } from './ballStore';
import type { EventBus } from './eventBus';
import { startRetention } from './retention';
import { DEMO_MATCH } from './teams';

export interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface SimulatorOptions {
  db: Pool;
  bus: EventBus;
  matchId: string;
  tickMs: number;
  log: Logger;
  now?: () => number;
  // Called after a committed ball has been published, with what the same statement did to predictions. It must not throw
  // and is never awaited: a slow or failing announcement cannot delay or break the next ball.
  afterCommit?: (ball: Ball, meta: WriteMeta, next: MatchInfo) => void;
  // A ready commentary line for the next ball, from memory; without one the ball carries its template line.
  lineFor?: LineLookup;
  // Creates the match row when it is missing (the demo match). Other matches must already exist.
  ensure?: () => Promise<void>;
}

// Skip a tick when the last ball is newer than this share of the tick: a second instance is writing.
const OVERLAP_SHARE = 0.6;
const MAX_BACKOFF_MS = 30_000;

// Writes one ball per tick for one match, forever. All timing and recovery rules live here; the ball rules do not.
export class Simulator {
  private running = false;
  private timer: NodeJS.Timeout | undefined;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  private cached: MatchInfo | null = null;
  private chain: Promise<unknown> = Promise.resolve(); // writes from the timer and from fire() never overlap in-process
  private lastSeq: number | null = null;
  private lastAt: number | null = null;
  private failures = 0;
  private readonly now: () => number;

  constructor(private readonly opts: SimulatorOptions) {
    this.now = opts.now ?? Date.now;
  }

  get isRunning(): boolean {
    return this.running;
  }

  status(): { running: boolean; lastSeq: number | null; lastAt: number | null } {
    return { running: this.running, lastSeq: this.lastSeq, lastAt: this.lastAt };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.loop;
    this.loop = undefined;
  }

  // Writes one ball now, ignoring the overlap rule. Used by the admin "fire" action.
  fire(): Promise<Ball> {
    return this.serial(async () => {
      const ball = await this.step(true);
      if (!ball) throw new Error('fire did not write a ball');
      return ball;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.chain.then(fn, fn);
    this.chain = result.catch(() => undefined);
    return result;
  }

  // One attempt to write the next ball. Returns null when the tick was skipped.
  private async step(force: boolean): Promise<Ball | null> {
    const { db, bus, matchId, tickMs } = this.opts;
    for (let attempt = 0; attempt < 3; attempt++) {
      let info = this.cached ?? (await loadMatch(db, matchId));
      if (!info && this.opts.ensure) {
        await this.opts.ensure();
        info = await loadMatch(db, matchId);
      }
      if (!info) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      this.lastSeq = info.lastSeq;
      this.lastAt = info.state?.lastAt ?? null;
      if (!force && info.state && this.now() - info.state.lastAt < tickMs * OVERLAP_SHARE) {
        this.cached = null; // someone else wrote very recently: re-read next time, write nothing now
        return null;
      }
      const result = await writeNextBall(db, info, this.now(), this.opts.lineFor);
      if (result === 'conflict') {
        this.cached = null; // another writer got there first: reload and look again
        continue;
      }
      this.cached = result.next;
      this.lastSeq = result.ball.seq;
      this.lastAt = result.next.state!.lastAt;
      bus.publish(matchId, result.ball); // only after the commit
      try {
        this.opts.afterCommit?.(result.ball, result.meta, result.next);
      } catch (err) {
        this.opts.log.warn({ matchId, err }, 'afterCommit failed');
      }
      return result.ball;
    }
    return null;
  }

  // Drift-corrected loop: each tick is scheduled from the planned time, not from when the last one finished,
  // and a long gap (sleep, outage) never turns into a burst of catch-up balls.
  private async run(): Promise<void> {
    const { tickMs, log, matchId } = this.opts;
    let nextAt = this.now();
    while (this.running) {
      try {
        await this.serial(() => this.step(false));
        if (this.failures > 0) log.info({ matchId }, 'simulator recovered');
        this.failures = 0;
      } catch (err) {
        this.failures++;
        this.cached = null;
        log.warn({ matchId, err, failures: this.failures }, 'simulator tick failed; will retry');
      }
      const t = this.now();
      let delay: number;
      if (this.failures > 0) {
        delay = Math.min(MAX_BACKOFF_MS, tickMs * 2 ** Math.min(this.failures, 5));
        nextAt = t + delay;
      } else {
        nextAt += tickMs;
        if (nextAt <= t) nextAt = t + tickMs; // fell behind: carry on at the normal pace, no catch-up burst
        delay = nextAt - t;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        this.timer = setTimeout(resolve, delay);
      });
    }
  }
}

// Owns the simulators of this process. The demo match always runs when the simulator is enabled.
export class SimulatorManager {
  private readonly sims = new Map<string, Simulator>();
  private stopRetention: (() => void) | undefined;

  // base.db is the writer pool (reserved for balls). Retention holds a connection while it deletes, so it uses retentionDb.
  constructor(private readonly base: Omit<SimulatorOptions, 'matchId' | 'ensure'> & { retentionDb: Pool }) {}

  get(matchId: string): Simulator {
    let sim = this.sims.get(matchId);
    if (!sim) {
      const ensure = matchId === DEMO_MATCH.id ? () => ensureMatch(this.base.db, DEMO_MATCH) : undefined;
      this.sims.set(matchId, (sim = new Simulator({ ...this.base, matchId, ensure })));
    }
    return sim;
  }

  // The demo simulator and the hourly retention job for its balls.
  startDemo(): void {
    this.get(DEMO_MATCH.id).start();
    this.stopRetention ??= startRetention(this.base.retentionDb, DEMO_MATCH.id, this.base.log);
  }

  status(matchId: string) {
    return this.sims.get(matchId)?.status() ?? { running: false, lastSeq: null, lastAt: null };
  }

  async stopAll(): Promise<void> {
    this.stopRetention?.();
    this.stopRetention = undefined;
    await Promise.all([...this.sims.values()].map((s) => s.stop()));
  }
}
