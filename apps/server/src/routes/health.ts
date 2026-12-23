import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { PATHS } from '@krikbuzz/shared';
import { DEMO_MATCH } from '../sim/teams';

interface DemoRow { last_seq: number; round: number; innings: number; last_at: string | null }

// One cheap primary-key lookup on the demo match: it proves the database answers, times the round trip,
// and carries the simulator's last-ball facts as written by whichever instance wrote them.
async function readDemo(app: FastifyInstance): Promise<{ row: DemoRow | undefined; latencyMs: number } | null> {
  const started = performance.now();
  try {
    const query = app.db.query<DemoRow>(
      `SELECT last_seq, round, innings, sim_state->>'lastAt' AS last_at FROM matches WHERE id = $1`,
      [DEMO_MATCH.id],
    );
    const result = await Promise.race([
      query,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000).unref()),
    ]);
    return { row: result.rows[0], latencyMs: Math.round((performance.now() - started) * 10) / 10 };
  } catch {
    return null;
  }
}

// Connection counts only. `waiting` above 0 on the main pool means requests are queueing for a connection; the writer
// pool is used by the simulator alone, so its `waiting` should always be 0.
const poolStats = (p: Pool) => ({ total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount });

export function registerHealthRoutes(app: FastifyInstance): void {
  // Must stay exactly {"status":"ok"} and must not touch the database (host health check).
  app.get(PATHS.health, async () => ({ status: 'ok' }));

  app.get(PATHS.healthDetails, async () => {
    const demo = await readDemo(app);
    const local = app.sim.status(DEMO_MATCH.id);
    const row = demo?.row;
    const lastAt = row?.last_at ? Number(row.last_at) : local.lastAt;
    return {
      status: demo ? 'ok' : 'degraded',
      database: demo ? 'ok' : 'down',
      databaseLatencyMs: demo ? demo.latencyMs : null,
      pools: { main: poolStats(app.db), writer: poolStats(app.writerDb) },
      uptimeSeconds: Math.round(process.uptime()),
      simulator: {
        status: local.running ? 'running' : 'stopped',
        lastSeq: row?.last_seq ?? local.lastSeq,
        lastBallAgeMs: lastAt ? Math.max(0, Date.now() - lastAt) : null,
        round: row?.round ?? null,
        innings: row?.innings ?? null,
      },
      realtime: app.hub.snapshot(),
      llm: app.llm.stats(),
      moderation: app.moderator.stats(),
      commentary: app.commentary.stats(),
      ask: app.ask.stats(),
      summaries: app.summaries.stats(),
      push: app.push.stats(),
    };
  });
}
