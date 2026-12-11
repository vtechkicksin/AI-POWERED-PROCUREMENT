import { hasPermission, type Permission } from '@procurement/shared';
import type { FastifyRequest } from 'fastify';
import { ForbiddenError, UnauthorizedError } from '../core/errors.js';

/**
 * preHandler factory: the request's role must have ALL the given permissions.
 * Must run after app.authenticate, which sets request.auth from the database:
 *
 *   app.post('/suppliers', { preHandler: [app.authenticate, requirePermission('supplier.manage')] }, ...)
 *
 * Order matters: no/invalid token -> 401 (from authenticate), valid user without the
 * permission -> 403 (from here).
 */
export function requirePermission(...required: Permission[]) {
  return async function checkPermission(request: FastifyRequest): Promise<void> {
    // Guards against a route that forgot app.authenticate: fail closed, never open.
    if (!request.auth) throw new UnauthorizedError();

    const missing = required.filter((p) => !hasPermission(request.auth.role, p));
    if (missing.length > 0) {
      // IDs, role and permission names only — no request data.
      request.log.warn(
        { userId: request.auth.userId, role: request.auth.role, missing },
        'permission denied',
      );
      throw new ForbiddenError();
    }
  };
}
