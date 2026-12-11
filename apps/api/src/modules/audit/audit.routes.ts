import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../../auth/require-permission.js';
import { withTenant } from '../../db/tenant.js';
import { listAuditLogQuerySchema } from './audit.schemas.js';
import { listAuditLog } from './audit.service.js';

/** Read-only by design: there is deliberately no route that changes audit entries. */
export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/audit-log',
    { preHandler: [app.authenticate, requirePermission('audit.read')] },
    async (request) => {
      const query = listAuditLogQuerySchema.parse(request.query);
      return withTenant(request.tenant, (tx) => listAuditLog(tx, query));
    },
  );
}
