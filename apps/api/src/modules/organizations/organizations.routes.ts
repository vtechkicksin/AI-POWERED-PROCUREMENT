import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../auth/password.js';
import { requirePermission } from '../../auth/require-permission.js';
import { withTenant } from '../../db/tenant.js';
import { idParamSchema } from '../users/users.schemas.js';
import {
  createOrganizationSchema,
  listOrganizationsQuerySchema,
  updateOrganizationSchema,
} from './organizations.schemas.js';
import {
  createOrganization,
  listOrganizations,
  updateOrganization,
} from './organizations.service.js';

/** Platform administration: super_admin only (org.manage). */
export async function organizationsRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: [app.authenticate, requirePermission('org.manage')] };

  app.get('/organizations', guard, async (request) => {
    const query = listOrganizationsQuerySchema.parse(request.query);
    return withTenant(request.tenant, (tx) => listOrganizations(tx, query));
  });

  app.post('/organizations', guard, async (request, reply) => {
    const { admin, ...org } = createOrganizationSchema.parse(request.body);
    const { password, ...adminRest } = admin;
    const passwordHash = await hashPassword(password); // outside the transaction (slow)
    const result = await withTenant(request.tenant, (tx) =>
      createOrganization(tx, request.auth, { ...org, admin: { ...adminRest, passwordHash } }),
    );
    return reply.code(201).send(result);
  });

  app.patch('/organizations/:id', guard, async (request) => {
    const { id } = idParamSchema.parse(request.params);
    const patch = updateOrganizationSchema.parse(request.body);
    const organization = await withTenant(request.tenant, (tx) =>
      updateOrganization(tx, request.auth, id, patch),
    );
    return { organization };
  });
}
