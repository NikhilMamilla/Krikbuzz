import type { Pool } from 'pg';
import type { Ball } from '@krikbuzz/shared';
import type { Logger } from '../sim/simulator';
import type { PushSend, PushTarget } from './send';

// Wicket notifications (B3). onBall() only starts work: it runs after the ball is committed, on the main pool, and nothing
// waits for it, so a slow push service can never delay a ball.

const PER_USER = 10; // the public demo login is shared, so one account can have several browsers
const CONCURRENCY = 5;
const BATCH = 500; // shortcut: at most this many subscriptions per wicket, longest waiting first; send in rounds when there are more
const QUIET_S = 60;

export interface PushOptions {
  db: Pool; // the main pool, never the writer's
  log: Logger;
  sender: { publicKey: string; send: PushSend } | null; // null: the feature is off
}

type Row = PushTarget & { id: string };
type Outcome = 'sent' | 'gone' | 'failed';

export class PushService {
  private readonly s = { sent: 0, failed: 0, removed: 0 };
  private run: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly o: PushOptions) {}

  get publicKey(): string | null {
    return this.o.sender?.publicKey ?? null;
  }

  stats() {
    return { enabled: this.o.sender !== null, ...this.s };
  }

  // Adds a browser, or moves it to the user who is logged in there now. False when the user no longer exists.
  async subscribe(userId: string, t: PushTarget): Promise<boolean> {
    const { rowCount } = await this.o.db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, keys) SELECT id, $2, $3::jsonb FROM users WHERE id = $1
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys, created_at = now()`,
      [userId, t.endpoint, JSON.stringify({ p256dh: t.keys.p256dh, auth: t.keys.auth })],
    );
    if (!rowCount) return false;
    await this.o.db.query(
      `DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN
         (SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT ${PER_USER})`,
      [userId],
    );
    return true;
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.o.db.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, endpoint]);
  }

  // Only to a browser of this user. It does not count as the wicket notification of this minute.
  async test(userId: string, endpoint: string): Promise<Outcome | 'unknown'> {
    const { rows } = await this.o.db.query<Row>('SELECT id, endpoint, keys FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, endpoint]);
    if (!rows[0]) return 'unknown';
    return this.deliver(rows[0], JSON.stringify({ title: 'Wicket alerts are on', body: 'This is a test. The next wicket looks like this.', tag: 'test' }));
  }

  // A wicket that falls while the last one is still being sent is skipped: those browsers were notified within the minute.
  onBall(ball: Ball, match: { teamA: string; teamB: string }): void {
    if (!ball.wicket || !this.o.sender || this.run || this.stopped) return;
    this.run = this.announce(ball, match)
      .catch((err: unknown) => this.o.log.warn({ matchId: ball.matchId, err }, 'wicket notifications failed'))
      .finally(() => { this.run = null; });
  }

  // Waits for the messages that are on their way, so nothing uses the pool after it closes.
  async stop(): Promise<void> {
    this.stopped = true;
    await this.run;
  }

  private async announce(ball: Ball, match: { teamA: string; teamB: string }): Promise<void> {
    // Claimed before sending: a message that fails is not repeated, because a late wicket is worth nothing.
    const { rows } = await this.o.db.query<Row>(
      `UPDATE push_subscriptions SET last_wicket_at = now() WHERE id IN
         (SELECT id FROM push_subscriptions WHERE last_wicket_at IS NULL OR last_wicket_at <= now() - make_interval(secs => ${QUIET_S})
          ORDER BY last_wicket_at NULLS FIRST, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
       RETURNING id, endpoint, keys`,
    );
    const payload = JSON.stringify(wicketMessage(ball, match));
    const worker = async () => {
      for (let row = rows.pop(); row && !this.stopped; row = rows.pop()) await this.deliver(row, payload);
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  }

  private async deliver(row: Row, payload: string): Promise<Outcome> {
    try {
      await this.o.sender!.send({ endpoint: row.endpoint, keys: row.keys }, payload);
      this.s.sent++;
      return 'sent';
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await this.o.db.query('DELETE FROM push_subscriptions WHERE id = $1', [row.id]);
        this.s.removed++;
        return 'gone';
      }
      this.s.failed++;
      this.o.log.warn({ status }, 'a push message was not delivered'); // never the endpoint: whoever has it can address the browser
      return 'failed';
    }
  }
}

// Team A bats first in every round, as everywhere else.
export function wicketMessage(ball: Ball, match: { teamA: string; teamB: string }) {
  const team = ball.innings === 1 ? match.teamA : match.teamB;
  return {
    title: `Wicket! ${ball.wicket!.player} is out`,
    body: `${team} ${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs} overs. Bowler: ${ball.bowler}.`,
    tag: 'wicket',
  };
}
