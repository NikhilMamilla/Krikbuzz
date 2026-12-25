import type { FastifyInstance } from 'fastify';
import { simulateBodySchema } from '@krikbuzz/shared';
import { createWindowLimiter } from '../auth/rateLimit';
import { AppError, parseBody } from '../errors';
import { loadMatch } from '../sim/ballStore';
import { DEMO_MATCH } from '../sim/teams';

const PER_MIN = 120;

// Admin only (the role is re-read from the database by the guard). The test admin's login is public, so calls are
// limited per account: without a limit one visitor could fill the database with balls.
export function registerSimulateRoute(app: FastifyInstance): void {
  const byUser = createWindowLimiter(PER_MIN, 60_000);
  app.post<{ Params: { id: string } }>('/api/matches/:id/simulate', { preHandler: app.requireRole('admin') }, async (req) => {
    const userId = req.user!.id;
    const wait = byUser.retryAfter(userId);
    if (wait) throw new AppError(429, 'RATE_LIMITED', 'Too many simulate calls, slow down', { 'Retry-After': String(wait) });
    byUser.record(userId);
    const { action } = parseBody(simulateBodySchema, req.body);
    const id = req.params.id;

    if (action === 'stop' && id === DEMO_MATCH.id) {
      throw new AppError(409, 'DEMO_ALWAYS_LIVE', 'The demo match is always live and cannot be stopped');
    }
    const sim = app.sim.get(id);

    if (action === 'fire') {
      const ball = await sim.fire(); // 404 MATCH_NOT_FOUND for an unknown match
      return { ok: true, running: sim.isRunning, lastSeq: ball.seq, ball };
    }

    const match = await loadMatch(app.db, id);
    if (!match && id !== DEMO_MATCH.id) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
    if (action === 'start') {
      if (id === DEMO_MATCH.id) app.sim.startDemo(); // the simulator creates the row if it is missing
      else sim.start();
    } else {
      await sim.stop();
    }
    return { ok: true, running: sim.isRunning, lastSeq: match?.lastSeq ?? 0 };
  });
}
