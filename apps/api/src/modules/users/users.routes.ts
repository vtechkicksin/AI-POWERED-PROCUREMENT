import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../auth/password.js';
import { requirePermission } from '../../auth/require-permission.js';
import { withTenant } from '../../db/tenant.js';
import {
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  updateUserSchema,
} from './users.schemas.js';
import { createUser, listUsers, updateUser } from './users.service.js';

export async function usersRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: [app.authenticate, requirePermission('user.manage')] };

  app.get('/users', guard, async (request) => {
    const query = listUsersQuerySchema.parse(request.query);
    return withTenant(request.tenant, (tx) => listUsers(tx, query));
  });

  app.post('/users', guard, async (request, reply) => {
    const { password, ...input } = createUserSchema.parse(request.body);
    // Hash BEFORE opening the transaction: scrypt is deliberately slow and we don't want
    // to hold a DB connection while it runs.
    const passwordHash = await hashPassword(password);
    const user = await withTenant(request.tenant, (tx) =>
      createUser(tx, request.auth, { ...input, passwordHash }),
    );
    return reply.code(201).send({ user });
  });

  app.patch('/users/:id', guard, async (request) => {
    const { id } = idParamSchema.parse(request.params);
    const patch = updateUserSchema.parse(request.body);
    const user = await withTenant(request.tenant, (tx) => updateUser(tx, request.auth, id, patch));
    return { user };
  });
}
