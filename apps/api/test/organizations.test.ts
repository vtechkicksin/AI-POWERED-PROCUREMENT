import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('orgapi');
const PASSWORD = 'Admin-Password-1';

let app: FastifyInstance;
let rootToken: string;
let existingOrgId: string;
let existingAdminToken: string;

const req = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const newOrgBody = (slugSuffix: string, adminLocal: string) => ({
  name: `Org ${slugSuffix}`,
  slug: `orgapi-${slugSuffix}`,
  admin: { email: t.email(adminLocal), fullName: 'New Admin', password: PASSWORD },
});

beforeAll(async () => {
  await t.connect();
  app = await buildApp({ loginRateLimitMax: 1000 });

  const rootId = await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin' });
  rootToken = app.jwt.sign({ sub: rootId, orgId: null, role: 'super_admin' });

  existingOrgId = await t.createOrg('existing');
  const adminId = await t.createUser({
    orgId: existingOrgId,
    localPart: 'admin',
    role: 'org_admin',
  });
  existingAdminToken = app.jwt.sign({ sub: adminId, orgId: existingOrgId, role: 'org_admin' });
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('POST /organizations', () => {
  it('creates the organization and its first org_admin, who can log in immediately', async () => {
    const res = await req('POST', '/organizations', rootToken, newOrgBody('alpha', 'alpha-admin'));

    expect(res.statusCode).toBe(201);
    const { organization, admin } = res.json();
    expect(organization).toMatchObject({ name: 'Org alpha', slug: 'orgapi-alpha', isActive: true });
    expect(admin).toMatchObject({
      email: t.email('alpha-admin'),
      role: 'org_admin',
      orgId: organization.id,
    });
    expect(res.body).not.toMatch(/password|scrypt/i);

    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: t.email('alpha-admin'), password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.orgId).toBe(organization.id);
  });

  it('writes organization.created and user.created audit entries', async () => {
    const { rows } = await t.owner.query(
      `SELECT a.action FROM audit_log a JOIN organizations o ON o.id = a.org_id
       WHERE o.slug = 'orgapi-alpha' ORDER BY a.action`,
    );
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['organization.created', 'user.created']),
    );
  });

  it('rejects a duplicate slug with 409', async () => {
    const res = await req('POST', '/organizations', rootToken, newOrgBody('alpha', 'other-admin'));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe('Slug already in use');
  });

  it('rejects a taken admin email with 409 AND does not leave a half-created organization', async () => {
    const res = await req('POST', '/organizations', rootToken, newOrgBody('beta', 'alpha-admin'));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe('Email already in use');

    const { rows } = await t.owner.query(`SELECT 1 FROM organizations WHERE slug = 'orgapi-beta'`);
    expect(rows).toHaveLength(0); // rolled back together with the failed admin insert
  });

  it.each([
    ['invalid slug', { ...newOrgBody('x', 'x'), slug: 'Bad Slug!' }, 'slug'],
    [
      'short admin password',
      { ...newOrgBody('y', 'y'), admin: { ...newOrgBody('y', 'y').admin, password: 'short' } },
      'admin.password',
    ],
  ])('%s -> 400', async (_case, body, field) => {
    const res = await req('POST', '/organizations', rootToken, body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.map((d: { path: string }) => d.path)).toContain(field);
  });
});

describe('GET /organizations', () => {
  it('lists organizations with user counts and a total', async () => {
    const res = await req('GET', '/organizations?pageSize=100', rootToken);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const alpha = body.items.find((o: { slug: string }) => o.slug === 'orgapi-alpha');
    expect(alpha.userCount).toBe(1);
    expect(body.total).toBeGreaterThanOrEqual(2);
    expect(body).toMatchObject({ page: 1, pageSize: 100 });
  });

  it('paginates', async () => {
    const res = await req('GET', '/organizations?page=1&pageSize=1', rootToken);
    expect(res.json().items).toHaveLength(1);
  });
});

describe('PATCH /organizations/:id', () => {
  it('disabling an organization locks out its users immediately; re-enabling restores access', async () => {
    const meBefore = await req('GET', '/auth/me', existingAdminToken);
    expect(meBefore.statusCode).toBe(200);

    const off = await req('PATCH', `/organizations/${existingOrgId}`, rootToken, {
      isActive: false,
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().organization.isActive).toBe(false);
    expect((await req('GET', '/auth/me', existingAdminToken)).statusCode).toBe(401);

    await req('PATCH', `/organizations/${existingOrgId}`, rootToken, { isActive: true });
    expect((await req('GET', '/auth/me', existingAdminToken)).statusCode).toBe(200);
  });

  it('audits the changed field names only', async () => {
    const { rows } = await t.owner.query(
      `SELECT metadata FROM audit_log WHERE action = 'organization.updated' AND entity_id = $1`,
      [existingOrgId],
    );
    expect(rows[0].metadata).toEqual({ changedFields: ['isActive'] });
  });

  it.each([
    ['empty body', {}],
    ['unknown field (slug is not editable)', { slug: 'new-slug' }],
  ])('%s -> 400', async (_case, body) => {
    const res = await req('PATCH', `/organizations/${existingOrgId}`, rootToken, body);
    expect(res.statusCode).toBe(400);
  });

  it('unknown id -> 404', async () => {
    const res = await req(
      'PATCH',
      '/organizations/00000000-0000-4000-8000-000000000000',
      rootToken,
      { name: 'Ghost' },
    );
    expect(res.statusCode).toBe(404);
  });
});

describe('permissions', () => {
  it.each([
    ['GET', '/organizations'],
    ['POST', '/organizations'],
    ['PATCH', '/organizations/00000000-0000-4000-8000-000000000000'],
  ] as const)('org_admin %s %s -> 403', async (method, url) => {
    const res = await req(method, url, existingAdminToken, { name: 'x' });
    expect(res.statusCode).toBe(403);
  });
});
