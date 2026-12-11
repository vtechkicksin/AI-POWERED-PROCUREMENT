import { ROLES, type Role } from '@procurement/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { z } from 'zod';
import { UnauthorizedError } from '../core/errors.js';
import { organizations, users } from '../db/schema/index.js';
import { withTenant, type TenantContext } from '../db/tenant.js';

/** Who is making the request — taken from the DATABASE, not just the token. */
export interface AuthContext {
  userId: string;
  orgId: string | null;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by app.authenticate. Only read these in routes protected by it. */
    auth: AuthContext;
    /** Pass to withTenant(request.tenant, ...) for every org-scoped query. */
    tenant: TenantContext;
  }
  interface FastifyInstance {
    /** preHandler that rejects the request with 401 unless it carries a valid, current login. */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
}

// Defence in depth: even a correctly signed token must have the shape we issue.
const tokenClaimsSchema = z.object({
  sub: z.guid(),
  orgId: z.guid().nullable(),
  role: z.enum(ROLES),
});

// Same answer for every failure: callers learn nothing about why.
const unauthorized = () => new UnauthorizedError('Authentication required');

async function authenticate(request: FastifyRequest): Promise<void> {
  // 1. Signature, expiry and algorithm (HS256 only — see app.ts) are checked by @fastify/jwt.
  if (!/^Bearer\s/i.test(request.headers.authorization ?? '')) throw unauthorized();
  let claims: z.infer<typeof tokenClaimsSchema>;
  try {
    claims = tokenClaimsSchema.parse(await request.jwtVerify());
  } catch {
    throw unauthorized();
  }

  // 2. The token proves WHO you are; the database says what you may do RIGHT NOW.
  //    Disabling a user or org, deleting a user, or changing a role takes effect on the
  //    very next request instead of when the token expires (up to 8h later).
  //    The lookup itself runs under RLS, scoped to the org the token claims.
  const tokenCtx = { orgId: claims.orgId, isSuperAdmin: claims.role === 'super_admin' };
  const current = await withTenant(tokenCtx, async (tx) => {
    const [row] = await tx
      .select({
        role: users.role,
        orgId: users.orgId,
        userActive: users.isActive,
        orgActive: organizations.isActive,
      })
      .from(users)
      .leftJoin(organizations, eq(organizations.id, users.orgId))
      .where(eq(users.id, claims.sub));
    return row;
  });

  if (!current || !current.userActive) throw unauthorized();
  if (current.orgId !== null && current.orgActive !== true) throw unauthorized();

  // 3. Use the CURRENT role and org from the database, never the (possibly stale) token values.
  request.auth = { userId: claims.sub, orgId: current.orgId, role: current.role };
  request.tenant = { orgId: current.orgId, isSuperAdmin: current.role === 'super_admin' };
}

/**
 * fastify-plugin makes `app.authenticate` visible to every route in the app
 * (plugins are otherwise encapsulated to their own scope).
 * Usage:  app.get('/x', { preHandler: app.authenticate }, handler)
 */
export const authenticatePlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('auth', null as unknown as AuthContext);
  app.decorateRequest('tenant', null as unknown as TenantContext);
  app.decorate('authenticate', authenticate);
});
