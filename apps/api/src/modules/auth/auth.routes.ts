import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from './auth.service.js';

const loginBodySchema = z.object({
  email: z.email().max(254),
  // Upper bound keeps hashing cost predictable for absurdly long inputs.
  password: z.string().min(1).max(200),
});

export interface AuthRoutesOptions {
  /** Max login attempts per IP per minute. */
  loginRateLimitMax: number;
}

export async function authRoutes(app: FastifyInstance, opts: AuthRoutesOptions): Promise<void> {
  app.post(
    '/auth/login',
    { config: { rateLimit: { max: opts.loginRateLimitMax, timeWindow: '1 minute' } } },
    async (request) => {
      const { email, password } = loginBodySchema.parse(request.body); // ZodError -> 400
      const user = await authenticate(email, password);
      const token = app.jwt.sign({ sub: user.id, orgId: user.orgId, role: user.role });
      return { token, user };
    },
  );
}
