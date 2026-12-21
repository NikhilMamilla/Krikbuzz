import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors';

// Guarded stub: the access rules are real, the simulator arrives in M2.
export function registerSimulateRoute(app: FastifyInstance): void {
  app.post('/api/matches/:id/simulate', { preHandler: app.requireRole('admin') }, async () => {
    throw new AppError(501, 'NOT_IMPLEMENTED', 'The simulator is not available yet');
  });
}
