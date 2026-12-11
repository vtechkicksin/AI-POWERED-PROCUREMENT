import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';

/** Liveness + database connectivity check. Public: no auth, no internal details exposed. */
export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { status: 'ok', db: 'up' };
    } catch (err) {
      // Log the real error for operators; the caller only learns that the DB is down.
      request.log.error({ err }, 'health check: database unreachable');
      return reply.code(503).send({ status: 'degraded', db: 'down' });
    }
  });
}
