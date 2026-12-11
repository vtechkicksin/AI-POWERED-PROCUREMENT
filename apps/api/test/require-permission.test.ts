import type { Role } from '@procurement/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { requirePermission } from '../src/auth/require-permission.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('perm');

let app: FastifyInstance;
let orgId: string;
const tokens = {} as Record<Role, string>;
const userIds = {} as Record<Role, string>;

const call = (url: string, token?: string) =>
  app.inject({
    method: 'GET',
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

beforeAll(async () => {
  await t.connect();
  orgId = await t.createOrg('acme');
  app = await buildApp();

  for (const role of ['org_admin', 'procurement_manager', 'employee', 'approver'] as const) {
    userIds[role] = await t.createUser({ orgId, localPart: role, role });
    tokens[role] = app.jwt.sign({ sub: userIds[role], orgId, role });
  }
  userIds.super_admin = await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin' });
  tokens.super_admin = app.jwt.sign({ sub: userIds.super_admin, orgId: null, role: 'super_admin' });

  // Test-only routes guarded like real ones will be.
  app.get(
    '/test/manage-suppliers',
    { preHandler: [app.authenticate, requirePermission('supplier.manage')] },
    async () => ({ ok: true }),
  );
  app.get(
    '/test/approve',
    { preHandler: [app.authenticate, requirePermission('pr.approve')] },
    async () => ({ ok: true }),
  );
  app.get(
    '/test/two-permissions',
    { preHandler: [app.authenticate, requirePermission('pr.read_all', 'po.generate')] },
    async () => ({ ok: true }),
  );
  // A route that (wrongly) forgot app.authenticate.
  app.get('/test/forgot-auth', { preHandler: requirePermission('pr.read_all') }, async () => ({
    ok: true,
  }));
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('requirePermission', () => {
  it('no token -> 401, not 403 (authentication is checked first)', async () => {
    expect((await call('/test/manage-suppliers')).statusCode).toBe(401);
  });

  it.each([
    ['procurement_manager', 200],
    ['org_admin', 403],
    ['employee', 403],
    ['approver', 403],
    ['super_admin', 403],
  ] as const)('supplier.manage as %s -> %i', async (role, status) => {
    expect((await call('/test/manage-suppliers', tokens[role])).statusCode).toBe(status);
  });

  it('403 response has the standard error body', async () => {
    const res = await call('/test/manage-suppliers', tokens.employee);
    expect(res.json()).toEqual({
      error: { code: 'FORBIDDEN', message: 'You do not have permission to do this' },
    });
  });

  it('requires ALL listed permissions', async () => {
    // procurement_manager has both; approver has pr.read_all but not po.generate.
    expect((await call('/test/two-permissions', tokens.procurement_manager)).statusCode).toBe(200);
    expect((await call('/test/two-permissions', tokens.approver)).statusCode).toBe(403);
  });

  it('a route that forgot app.authenticate fails closed (401), never open', async () => {
    expect((await call('/test/forgot-auth', tokens.org_admin)).statusCode).toBe(401);
  });

  it('a role changed in the database applies immediately, with the old token', async () => {
    const token = tokens.employee; // token says employee
    expect((await call('/test/approve', token)).statusCode).toBe(403);

    await t.owner.query(`UPDATE users SET role = 'approver' WHERE id = $1`, [userIds.employee]);
    try {
      expect((await call('/test/approve', token)).statusCode).toBe(200);
    } finally {
      await t.owner.query(`UPDATE users SET role = 'employee' WHERE id = $1`, [userIds.employee]);
    }
  });
});
