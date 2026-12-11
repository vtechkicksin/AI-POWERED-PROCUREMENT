import type { Role } from '@procurement/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('auditapi');

let app: FastifyInstance;
let orgA: string;
let orgB: string;
let adminAId: string;
let leaverId: string; // a user who acts, then gets deleted
const tokens = {} as Record<Role, string>;
const ENTITY = '11111111-1111-4111-8111-111111111111';

type Entry = { action: string; actor: { email: string } | null; orgId: string };
const list = async (query = '', token = tokens.org_admin) => {
  const res = await app.inject({
    method: 'GET',
    url: `/audit-log${query}`,
    headers: { authorization: `Bearer ${token}` },
  });
  return res;
};
const actions = async (query = '', token = tokens.org_admin) =>
  ((await list(query, token)).json().items as Entry[]).map((e) => e.action);

async function seedEntry(
  orgId: string | null,
  actorUserId: string | null,
  action: string,
  createdAt: string,
  entityId: string | null = null,
) {
  await t.owner.query(
    `INSERT INTO audit_log (org_id, actor_user_id, action, entity_type, entity_id, metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, '{"changedFields":["role"]}', $6)`,
    [orgId, actorUserId, action, action.split('.')[0], entityId, createdAt],
  );
}

beforeAll(async () => {
  await t.connect();
  app = await buildApp();

  orgA = await t.createOrg('a');
  orgB = await t.createOrg('b');
  adminAId = await t.createUser({ orgId: orgA, localPart: 'admin-a', role: 'org_admin' });
  const adminBId = await t.createUser({ orgId: orgB, localPart: 'admin-b', role: 'org_admin' });
  leaverId = await t.createUser({ orgId: orgA, localPart: 'leaver', role: 'employee' });
  const rootId = await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin' });

  tokens.org_admin = app.jwt.sign({ sub: adminAId, orgId: orgA, role: 'org_admin' });
  tokens.super_admin = app.jwt.sign({ sub: rootId, orgId: null, role: 'super_admin' });
  for (const role of ['procurement_manager', 'employee', 'approver'] as const) {
    const id = await t.createUser({ orgId: orgA, localPart: role, role });
    tokens[role] = app.jwt.sign({ sub: id, orgId: orgA, role });
  }

  // Org A history (oldest -> newest)
  await seedEntry(orgA, rootId, 'organization.created', '2026-01-01T09:00:00Z');
  await seedEntry(orgA, adminAId, 'user.created', '2026-02-01T09:00:00Z', ENTITY);
  await seedEntry(orgA, adminAId, 'user.updated', '2026-03-01T09:00:00Z', ENTITY);
  await seedEntry(orgA, leaverId, 'pr.created', '2026-04-01T09:00:00Z');
  // Org B history — must never be visible to org A
  await seedEntry(orgB, adminBId, 'secret.b', '2026-03-15T09:00:00Z');
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('GET /audit-log', () => {
  it("org_admin sees only their organization's entries, newest first", async () => {
    expect(await actions()).toEqual([
      'pr.created',
      'user.updated',
      'user.created',
      'organization.created',
    ]);
    expect((await list()).json().total).toBe(4);
  });

  it('includes the actor and the metadata', async () => {
    const entry = (await list('?action=user.updated')).json().items[0];
    expect(entry).toMatchObject({
      action: 'user.updated',
      entityType: 'user',
      entityId: ENTITY,
      orgId: orgA,
      metadata: { changedFields: ['role'] },
      actor: { id: adminAId, fullName: 'admin-a', email: t.email('admin-a') },
    });
  });

  it("hides the platform operator's identity from tenants (RLS on the join)", async () => {
    const entry = (await list('?action=organization.created')).json().items[0];
    expect(entry.actorUserId).not.toBeNull();
    expect(entry.actor).toBeNull();
  });

  it.each([
    ['action', '?action=user.created', ['user.created']],
    ['entityType', '?entityType=user', ['user.updated', 'user.created']],
    ['entityId', `?entityId=${ENTITY}`, ['user.updated', 'user.created']],
    ['actorUserId', () => `?actorUserId=${adminAId}`, ['user.updated', 'user.created']],
    ['combined', `?entityType=user&action=user.updated`, ['user.updated']],
    [
      'date range',
      '?from=2026-02-01T00:00:00Z&to=2026-03-31T23:59:59Z',
      ['user.updated', 'user.created'],
    ],
    ['date only', '?from=2026-03-02', ['pr.created']],
  ])('filters by %s', async (_name, query, expected) => {
    const q = typeof query === 'function' ? query() : query;
    expect(await actions(q)).toEqual(expected);
  });

  it('paginates with a correct total', async () => {
    const body = (await list('?page=2&pageSize=3')).json();
    expect(body).toMatchObject({ page: 2, pageSize: 3, total: 4 });
    expect(body.items.map((e: Entry) => e.action)).toEqual(['organization.created']);
  });

  it.each([
    ['from after to', '?from=2026-05-01&to=2026-01-01'],
    ['not a date', '?from=yesterday'],
    ['entityId not a uuid', '?entityId=123'],
  ])('rejects %s with 400', async (_name, query) => {
    expect((await list(query)).statusCode).toBe(400);
  });

  it('keeps entries when the actor is deleted; actor becomes null', async () => {
    await t.owner.query(`DELETE FROM users WHERE id = $1`, [leaverId]);
    const entry = (await list('?action=pr.created')).json().items[0];
    expect(entry).toMatchObject({ action: 'pr.created', actorUserId: null, actor: null });
  });
});

describe('super_admin', () => {
  it('sees all organizations and can narrow with orgId', async () => {
    const all = await actions('?pageSize=100', tokens.super_admin);
    expect(all).toEqual(expect.arrayContaining(['secret.b', 'pr.created']));

    expect(await actions(`?orgId=${orgB}`, tokens.super_admin)).toEqual(['secret.b']);
  });
});

describe('access', () => {
  it.each(['procurement_manager', 'employee', 'approver'] as const)('%s -> 403', async (role) => {
    expect((await list('', tokens[role])).statusCode).toBe(403);
  });

  it.each(['POST', 'PATCH', 'DELETE', 'PUT'] as const)(
    '%s /audit-log -> 404 (no route can change history)',
    async (method) => {
      const res = await app.inject({
        method,
        url: '/audit-log',
        headers: { authorization: `Bearer ${tokens.org_admin}` },
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    },
  );
});
