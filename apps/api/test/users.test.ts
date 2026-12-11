import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('userapi');
const PASSWORD = 'User-Password-1';

let app: FastifyInstance;
let orgA: string;
let orgB: string;
let adminAId: string;
let adminA: string; // token
let rootToken: string;
let root2Id: string;
let bobBId: string; // user in org B
let employeeToken: string;

const req = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const newUser = (local: string, extra: object = {}) => ({
  email: t.email(local),
  fullName: `User ${local}`,
  password: PASSWORD,
  role: 'employee',
  ...extra,
});

beforeAll(async () => {
  await t.connect();
  app = await buildApp({ loginRateLimitMax: 1000 });

  orgA = await t.createOrg('a');
  orgB = await t.createOrg('b');
  adminAId = await t.createUser({ orgId: orgA, localPart: 'admin-a', role: 'org_admin' });
  adminA = app.jwt.sign({ sub: adminAId, orgId: orgA, role: 'org_admin' });
  bobBId = await t.createUser({ orgId: orgB, localPart: 'bob-b' });

  const rootId = await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin' });
  rootToken = app.jwt.sign({ sub: rootId, orgId: null, role: 'super_admin' });
  root2Id = await t.createUser({ orgId: null, localPart: 'root2', role: 'super_admin' });

  const empId = await t.createUser({ orgId: orgA, localPart: 'emp-a' });
  employeeToken = app.jwt.sign({ sub: empId, orgId: orgA, role: 'employee' });
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('POST /users', () => {
  it('org_admin creates a user in their own org; the user can log in', async () => {
    const res = await req('POST', '/users', adminA, newUser('carol', { department: 'Plant 1' }));
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({
      email: t.email('carol'),
      role: 'employee',
      department: 'Plant 1',
      orgId: orgA,
      isActive: true,
    });
    expect(res.body).not.toMatch(/password|scrypt/i);

    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: t.email('carol'), password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
  });

  it('cannot create a super_admin through the API', async () => {
    const res = await req('POST', '/users', adminA, newUser('evil', { role: 'super_admin' }));
    expect(res.statusCode).toBe(400);
  });

  it('org_admin cannot create a user in another organization', async () => {
    const res = await req('POST', '/users', adminA, newUser('sneaky', { orgId: orgB }));
    expect(res.statusCode).toBe(403);
  });

  it('rejects a duplicate email in any letter case with 409', async () => {
    const res = await req('POST', '/users', adminA, newUser('CAROL'));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe('Email already in use');
  });

  it('rejects a weak password', async () => {
    const res = await req('POST', '/users', adminA, newUser('weak', { password: 'short' }));
    expect(res.statusCode).toBe(400);
  });

  describe('as super_admin', () => {
    it('must name the organization', async () => {
      expect((await req('POST', '/users', rootToken, newUser('noorg'))).statusCode).toBe(400);
    });

    it('can create a user in any organization', async () => {
      const res = await req('POST', '/users', rootToken, newUser('dave', { orgId: orgB }));
      expect(res.statusCode).toBe(201);
      expect(res.json().user.orgId).toBe(orgB);
    });

    it('unknown organization -> 404', async () => {
      const res = await req(
        'POST',
        '/users',
        rootToken,
        newUser('ghost', { orgId: '00000000-0000-4000-8000-000000000000' }),
      );
      expect(res.statusCode).toBe(404);
    });
  });
});

describe('GET /users', () => {
  it("org_admin sees only their own organization's users", async () => {
    const res = await req('GET', '/users?pageSize=100', adminA);
    expect(res.statusCode).toBe(200);
    const orgIds = new Set(res.json().items.map((u: { orgId: string }) => u.orgId));
    expect([...orgIds]).toEqual([orgA]);
    expect(res.body).not.toContain(t.email('bob-b'));
  });

  it('returns a correct total and paginates', async () => {
    const all = (await req('GET', '/users?pageSize=100', adminA)).json();
    const page1 = (await req('GET', '/users?page=1&pageSize=1', adminA)).json();
    expect(page1.items).toHaveLength(1);
    expect(page1.total).toBe(all.items.length);
  });

  it('filters by role and searches name/email', async () => {
    const admins = (await req('GET', '/users?role=org_admin', adminA)).json();
    expect(admins.items.map((u: { email: string }) => u.email)).toEqual([t.email('admin-a')]);

    const search = (await req('GET', '/users?search=caRol', adminA)).json();
    expect(search.items.map((u: { email: string }) => u.email)).toEqual([t.email('carol')]);
  });

  it('treats % and _ in search literally (no wildcard injection)', async () => {
    const res = (await req('GET', `/users?search=${encodeURIComponent('%')}`, adminA)).json();
    expect(res.items).toEqual([]);
  });

  it('rejects an oversized page', async () => {
    expect((await req('GET', '/users?pageSize=500', adminA)).statusCode).toBe(400);
  });
});

describe('PATCH /users/:id', () => {
  const carolId = async () =>
    (await req('GET', '/users?search=carol', adminA)).json().items[0].id as string;

  it('updates a user and audits field NAMES only', async () => {
    const id = await carolId();
    const res = await req('PATCH', `/users/${id}`, adminA, {
      fullName: 'Carol Secretname',
      role: 'approver',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ fullName: 'Carol Secretname', role: 'approver' });

    const { rows } = await t.owner.query(
      `SELECT metadata FROM audit_log WHERE action = 'user.updated' AND entity_id = $1`,
      [id],
    );
    expect(rows[0].metadata).toEqual({ changedFields: ['fullName', 'role'] });
    expect(JSON.stringify(rows)).not.toContain('Secretname');
  });

  it("another organization's user is 404 (not 403 — existence isn't revealed)", async () => {
    const res = await req('PATCH', `/users/${bobBId}`, adminA, { fullName: 'hacked' });
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['change own role', { role: 'employee' }],
    ['deactivate self', { isActive: false }],
  ])('cannot %s (lock-out protection)', async (_case, body) => {
    const res = await req('PATCH', `/users/${adminAId}`, adminA, body);
    expect(res.statusCode).toBe(400);
  });

  it('can still rename themselves', async () => {
    const res = await req('PATCH', `/users/${adminAId}`, adminA, { fullName: 'Admin A' });
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ['email (not editable)', { email: 'x@y.test' }],
    ['orgId (not editable)', { orgId: orgB }],
    ['promotion to super_admin', { role: 'super_admin' }],
    ['empty body', {}],
  ])('rejects %s with 400', async (_case, body) => {
    const res = await req('PATCH', `/users/${await carolId()}`, adminA, body);
    expect(res.statusCode).toBe(400);
  });

  it("deactivating a user rejects that user's existing token on the next request", async () => {
    const id = await carolId();
    const carolToken = app.jwt.sign({ sub: id, orgId: orgA, role: 'approver' });
    expect((await req('GET', '/auth/me', carolToken)).statusCode).toBe(200);

    await req('PATCH', `/users/${id}`, adminA, { isActive: false });
    expect((await req('GET', '/auth/me', carolToken)).statusCode).toBe(401);
  });

  it('super_admin accounts cannot be modified through the API', async () => {
    const res = await req('PATCH', `/users/${root2Id}`, rootToken, { fullName: 'x' });
    expect(res.statusCode).toBe(403);
  });
});

describe('permissions', () => {
  it.each([
    ['GET', '/users'],
    ['POST', '/users'],
  ] as const)('employee %s %s -> 403', async (method, url) => {
    expect((await req(method, url, employeeToken, newUser('x'))).statusCode).toBe(403);
  });
});
