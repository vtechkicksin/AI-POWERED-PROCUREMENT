import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UnauthorizedError } from '../../core/errors.js';
import { organizations, users } from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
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

  /** The current user's profile (the frontend calls this after login / page reload). */
  app.get('/auth/me', { preHandler: app.authenticate }, async (request) => {
    const user = await withTenant(request.tenant, async (tx) => {
      const [row] = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          role: users.role,
          department: users.department,
          orgId: users.orgId,
          organizationName: organizations.name,
        })
        .from(users)
        .leftJoin(organizations, eq(organizations.id, users.orgId))
        .where(eq(users.id, request.auth.userId));
      return row;
    });
    // Only possible if the user was deleted between authenticate and here.
    if (!user) throw new UnauthorizedError();
    return { user };
  });
}
