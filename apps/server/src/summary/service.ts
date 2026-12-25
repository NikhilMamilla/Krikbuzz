import type { Pool } from 'pg';
import type { Ball, InningsSummary } from '@krikbuzz/shared';
import { loadContext } from '../ask/facts';
import { playersOf } from '../ask/query';
import { parseLines } from '../commentary/prompt';
import type { LlmClient } from '../llm/client';
import type { MatchInfo } from '../sim/ballStore';
import type { EventBus } from '../sim/eventBus';
import type { Logger } from '../sim/simulator';
import { computeHighlights, summaryMessages, validateHighlight } from './highlights';

// Innings summaries (G2). After every ball the service asks one question in memory: has the innings that finished last
// been summarised? That covers the end of an innings, a restart in the middle of the work, and a database error, all in
// the same way. Nothing here runs on the ball path: onBall() only starts work.

export interface SummaryOptions {
  db: Pool; // the main pool, never the writer's
  bus: EventBus;
  llm: LlmClient;
  log: Logger;
  watched: (matchId: string) => boolean; // the model is asked only while somebody watches; the facts are stored either way
  deadlineMs?: number;
  providerTimeoutMs?: number;
  now?: () => number;
}

const RETRY_MS = 30_000; // after a database error

export class SummaryService {
  private readonly matches = new Map<string, { done: string; busy: boolean; retryAt: number }>();
  private readonly s = { stored: 0, reworded: 0, rejected: 0 };
  private readonly work = new Set<Promise<unknown>>();
  private readonly abort = new AbortController();

  constructor(private readonly o: SummaryOptions) {}

  stats() {
    return { ...this.s };
  }

  onBall(ball: Ball, next: MatchInfo): void {
    const st = next.state?.st;
    if (!st || this.abort.signal.aborted) return;
    const round = st.innings === 2 ? st.round : st.round - 1;
    const innings = st.innings === 2 ? 1 : 2;
    if (round < 1) return;
    let m = this.matches.get(ball.matchId);
    if (!m) this.matches.set(ball.matchId, (m = { done: '', busy: false, retryAt: 0 }));
    const key = `${round}/${innings}`;
    const now = (this.o.now ?? Date.now)();
    if (m.done === key || m.busy || now < m.retryAt) return;
    const state = m;
    state.busy = true;
    const p = this.summarise(ball.matchId, round, innings)
      .then(() => { state.done = key; })
      .catch((err: unknown) => {
        state.retryAt = now + RETRY_MS;
        this.o.log.warn({ matchId: ball.matchId, round, innings, err }, 'innings summary failed');
      })
      .finally(() => {
        state.busy = false;
        this.work.delete(p);
      });
    this.work.add(p);
  }

  // Waits for work in progress, so nothing uses the pool after it closes. A model call is not waited for: the innings has
  // no row yet, so the next start summarises it.
  async stop(): Promise<void> {
    this.abort.abort();
    await Promise.allSettled([...this.work]);
  }

  private async summarise(matchId: string, round: number, innings: 1 | 2): Promise<void> {
    const { db, bus } = this.o;
    const known = await db.query('SELECT 1 FROM innings_summaries WHERE match_id = $1 AND round = $2 AND innings = $3', [matchId, round, innings]);
    if (known.rowCount) return;
    const c = await loadContext(db, matchId);
    const facts = c ? await computeHighlights(db, c, round, innings) : [];
    if (!c || facts.length === 0) return; // balls no longer stored: no summary rather than a wrong one
    const worded = this.o.llm.configured && this.o.watched(matchId) ? await this.reword(facts, [...playersOf(c), c.teamA, c.teamB]) : [];
    if (this.abort.signal.aborted) return;
    const highlights = facts.map((h, i) => worded[i] ?? h.text);
    const source = worded.some(Boolean) ? 'ai' : 'template';
    // The primary key makes this happen once, also with two processes; only the one that stored the row announces it.
    const { rowCount } = await db.query(
      `INSERT INTO innings_summaries (match_id, round, innings, highlights, source) VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT DO NOTHING`,
      [matchId, round, innings, JSON.stringify(highlights), source],
    );
    if (!rowCount) return;
    this.s.stored++;
    bus.emit(matchId, { type: 'innings_summary', matchId, innings, round, highlights });
  }

  // One entry per highlight: the accepted rewording, or undefined to keep the server's sentence.
  private async reword(facts: Awaited<ReturnType<typeof computeHighlights>>, players: string[]): Promise<(string | undefined)[]> {
    const stopped = new Promise<null>((done) => this.abort.signal.addEventListener('abort', () => done(null), { once: true }));
    const call = this.o.llm.complete({
      feature: 'summary', messages: summaryMessages(facts), maxTokens: 400, temperature: 0.7,
      deadlineMs: this.o.deadlineMs ?? 30_000, providerTimeoutMs: this.o.providerTimeoutMs ?? 10_000, // nobody waits for it
    }).catch(() => null); // no provider, no budget, all failed: the server's sentences stand
    const lines = parseLines((await Promise.race([call, stopped]))?.text ?? '', facts.length);
    return facts.map((h, i) => {
      const raw = lines?.get(i + 1);
      if (raw === undefined) return undefined;
      const v = validateHighlight(raw, h, players);
      if (!v.ok) {
        this.s.rejected++;
        return undefined;
      }
      this.s.reworded++;
      return v.text;
    });
  }
}

const KEEP_ON_WIRE = 10;

// Newest first.
export async function readSummaries(db: Pool, matchId: string): Promise<InningsSummary[]> {
  const { rows } = await db.query<Omit<InningsSummary, 'createdAt'> & { createdAt: Date }>(
    `SELECT match_id AS "matchId", round, innings, highlights, source, created_at AS "createdAt" FROM innings_summaries
     WHERE match_id = $1 ORDER BY round DESC, innings DESC LIMIT ${KEEP_ON_WIRE}`, [matchId]);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}
