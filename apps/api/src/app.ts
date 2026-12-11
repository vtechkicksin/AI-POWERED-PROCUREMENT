import fastifyJwt from '@fastify/jwt';
import fastifyRateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { authenticatePlugin } from './auth/authenticate.js';
import './auth/jwt.js'; // JWT payload typings
import { config } from './config.js';
import { registerErrorHandler } from './core/error-handler.js';
import { TooManyRequestsError } from './core/errors.js';
import { auditRoutes } from './modules/audit/audit.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { organizationsRoutes } from './modules/organizations/organizations.routes.js';
import { usersRoutes } from './modules/users/users.routes.js';
import { healthRoutes } from './routes/health.js';

export interface BuildAppOptions {
  /** Login attempts per IP per minute (tests raise it so many logins don't trip it). */
  loginRateLimitMax?: number;
}

/**
 * Builds the Fastify app without starting it.
 * Tests call buildApp() and use app.inject() — no real network port needed.
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'test' ? 'silent' : 'info',
      // Never write credentials to logs.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
  });

  // Registered first so it applies to every route below.
  registerErrorHandler(app);

  await app.register(fastifyJwt, {
    secret: config.JWT_SECRET,
    sign: { algorithm: 'HS256', expiresIn: config.JWT_EXPIRES_IN },
    verify: { algorithms: ['HS256'] }, // reject tokens claiming any other algorithm
  });

  // Not global: only routes that opt in (e.g. login) are rate-limited for now.
  await app.register(fastifyRateLimit, {
    global: false,
    errorResponseBuilder: () => new TooManyRequestsError(),
  });

  // Adds app.authenticate (used as a preHandler on protected routes).
  await app.register(authenticatePlugin);

  await app.register(healthRoutes);
  await app.register(authRoutes, { loginRateLimitMax: options.loginRateLimitMax ?? 10 });
  await app.register(organizationsRoutes);
  await app.register(usersRoutes);
  await app.register(auditRoutes);

  return app;
}
