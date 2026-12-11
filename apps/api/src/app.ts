import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { healthRoutes } from './routes/health.js';

/**
 * Builds the Fastify app without starting it.
 * Tests call buildApp() and use app.inject() — no real network port needed.
 */
export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'test' ? 'silent' : 'info',
      // Never write credentials to logs.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
  });

  await app.register(healthRoutes);

  return app;
}
