import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';
import { makeJwt } from './helpers/jwt.js';

const t = createTestDb('authmw');

let app: FastifyInstance;
let orgId: string;
let aliceId: string;

const nowSec = () => Math.floor(Date.now() / 1000);
const me = (authorization?: string) =>
  app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: authorization ? { authorization } : {},
  });
/** A token exactly like the one /auth/login issues for alice. */
const aliceToken = () => app.jwt.sign({ sub: aliceId, orgId, role: 'employee' });
const UNAUTHORIZED = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };

beforeAll(async () => {
  await t.connect();
  orgId = await t.createOrg('acme');
  aliceId = await t.createUser({ orgId, localPart: 'alice', role: 'employee' });
  app = await buildApp();
  // Test-only route exposing what authenticate attached to the request.
  app.get('/test/context', { preHandler: app.authenticate }, async (request) => ({
    auth: request.auth,
    tenant: request.tenant,
  }));
});

// Every test starts from a healthy alice in an active org.
beforeEach(async () => {
  await t.owner.query(`UPDATE organizations SET is_active = true WHERE id = $1`, [orgId]);
  await t.owner.query(`UPDATE users SET is_active = true, role = 'employee' WHERE id = $1`, [
    aliceId,
  ]);
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('valid token', () => {
  it('GET /auth/me returns the current user', async () => {
    const res = await me(`Bearer ${aliceToken()}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toEqual({
      id: aliceId,
      email: t.email('alice'),
      fullName: 'alice',
      role: 'employee',
      department: null,
      orgId,
      organizationName: 'acme',
    });
  });

  it('attaches auth and tenant context for handlers', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/test/context',
      headers: { authorization: `Bearer ${aliceToken()}` },
    });
    expect(res.json()).toEqual({
      auth: { userId: aliceId, orgId, role: 'employee' },
      tenant: { orgId, isSuperAdmin: false },
    });
  });
});

describe('rejected tokens -> 401 with the same body', () => {
  const valid = () => ({ sub: aliceId, orgId, role: 'employee', iat: nowSec() });

  it.each([
    ['no Authorization header', () => undefined],
    ['not a JWT', () => 'Bearer not-a-jwt'],
    ['Basic instead of Bearer', () => `Basic ${Buffer.from('a:b').toString('base64')}`],
    ['signed with another secret', () => `Bearer ${makeJwt(valid(), { secret: 'x'.repeat(40) })}`],
    [
      'expired',
      () =>
        `Bearer ${makeJwt({ ...valid(), iat: nowSec() - 7200, exp: nowSec() - 3600 }, { secret: config.JWT_SECRET })}`,
    ],
    ['alg "none" (unsigned)', () => `Bearer ${makeJwt(valid(), { alg: 'none' })}`],
    [
      'tampered payload (role changed, old signature kept)',
      () => {
        const [h, , s] = aliceToken().split('.');
        const forged = Buffer.from(JSON.stringify({ ...valid(), role: 'org_admin' })).toString(
          'base64url',
        );
        return `Bearer ${h}.${forged}.${s}`;
      },
    ],
    [
      'correctly signed but malformed claims',
      () => `Bearer ${app.jwt.sign({ sub: 'not-a-uuid', orgId, role: 'employee' })}`,
    ],
    [
      'correctly signed but unknown role',
      () => `Bearer ${makeJwt({ ...valid(), role: 'god_mode' }, { secret: config.JWT_SECRET })}`,
    ],
  ])('%s', async (_case, header) => {
    const res = await me(header());
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(UNAUTHORIZED);
  });
});

describe('the database, not the token, decides (option B)', () => {
  it('a user disabled after login is rejected on the next request', async () => {
    const token = aliceToken();
    expect((await me(`Bearer ${token}`)).statusCode).toBe(200);

    await t.owner.query(`UPDATE users SET is_active = false WHERE id = $1`, [aliceId]);
    expect((await me(`Bearer ${token}`)).statusCode).toBe(401);
  });

  it('a user whose organization is disabled after login is rejected', async () => {
    const token = aliceToken();
    await t.owner.query(`UPDATE organizations SET is_active = false WHERE id = $1`, [orgId]);
    expect((await me(`Bearer ${token}`)).statusCode).toBe(401);
  });

  it('a role change applies immediately, even with the old token', async () => {
    const token = aliceToken(); // says role: employee
    await t.owner.query(`UPDATE users SET role = 'approver' WHERE id = $1`, [aliceId]);

    const res = await me(`Bearer ${token}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().user.role).toBe('approver');
  });

  it('a deleted user is rejected', async () => {
    const bobId = await t.createUser({ orgId, localPart: 'bob' });
    const token = app.jwt.sign({ sub: bobId, orgId, role: 'employee' });
    await t.owner.query(`DELETE FROM users WHERE id = $1`, [bobId]);

    expect((await me(`Bearer ${token}`)).statusCode).toBe(401);
  });

  it("a token claiming another org can't reach the user (RLS hides them)", async () => {
    const otherOrg = await t.createOrg('other');
    const token = app.jwt.sign({ sub: aliceId, orgId: otherOrg, role: 'employee' });

    expect((await me(`Bearer ${token}`)).statusCode).toBe(401);
  });
});
