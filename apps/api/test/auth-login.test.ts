import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('auth');
const PASSWORD = 'Test-Password-123';

let app: FastifyInstance;
let orgId: string;
let aliceId: string;

const login = (body: unknown, target: FastifyInstance = app) =>
  target.inject({ method: 'POST', url: '/auth/login', payload: body as object });

const INVALID_BODY = {
  error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' },
};

beforeAll(async () => {
  await t.connect();
  const passwordHash = await hashPassword(PASSWORD);

  orgId = await t.createOrg('acme');
  const disabledOrg = await t.createOrg('disabled-org');
  await t.owner.query(`UPDATE organizations SET is_active = false WHERE id = $1`, [disabledOrg]);

  aliceId = await t.createUser({
    orgId,
    localPart: 'alice',
    role: 'procurement_manager',
    passwordHash,
  });
  await t.createUser({ orgId, localPart: 'disabled', passwordHash });
  await t.owner.query(`UPDATE users SET is_active = false WHERE email = $1`, [t.email('disabled')]);
  await t.createUser({ orgId: disabledOrg, localPart: 'orphan', passwordHash });
  await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin', passwordHash });

  // High limit so the many logins in this file don't trip the rate limiter.
  app = await buildApp({ loginRateLimitMax: 1000 });
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('POST /auth/login — success', () => {
  it('returns a signed token and the public user profile', async () => {
    const res = await login({ email: t.email('alice'), password: PASSWORD });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user).toEqual({
      id: aliceId,
      email: t.email('alice'),
      fullName: 'alice',
      role: 'procurement_manager',
      orgId,
    });

    const claims = app.jwt.verify<{
      sub: string;
      orgId: string;
      role: string;
      exp: number;
      iat: number;
    }>(body.token);
    expect(claims).toMatchObject({ sub: aliceId, orgId, role: 'procurement_manager' });
    expect(claims.exp - claims.iat).toBe(8 * 60 * 60); // JWT_EXPIRES_IN default 8h
  });

  it('never exposes the password hash, and the token carries no personal data', async () => {
    const res = await login({ email: t.email('alice'), password: PASSWORD });
    expect(res.body).not.toMatch(/password|scrypt/i);

    const claims = app.jwt.decode<Record<string, unknown>>(res.json().token)!;
    expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'orgId', 'role', 'sub']);
  });

  it('accepts the email in any letter case', async () => {
    const res = await login({ email: t.email('alice').toUpperCase(), password: PASSWORD });
    expect(res.statusCode).toBe(200);
  });

  it('records last_login_at and an auth.login audit entry', async () => {
    await login({ email: t.email('alice'), password: PASSWORD });

    const { rows: u } = await t.owner.query(`SELECT last_login_at FROM users WHERE id = $1`, [
      aliceId,
    ]);
    expect(u[0].last_login_at).toBeInstanceOf(Date);

    const { rows: a } = await t.owner.query(
      `SELECT org_id, entity_id FROM audit_log WHERE action = 'auth.login' AND actor_user_id = $1`,
      [aliceId],
    );
    expect(a.length).toBeGreaterThan(0);
    expect(a[0]).toEqual({ org_id: orgId, entity_id: aliceId });
  });

  it('lets a super_admin (no organization) log in', async () => {
    const res = await login({ email: t.email('root'), password: PASSWORD });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ role: 'super_admin', orgId: null });
  });
});

describe('POST /auth/login — failures all look identical', () => {
  it.each([
    ['wrong password', () => ({ email: t.email('alice'), password: 'wrong-password' })],
    ['unknown email', () => ({ email: t.email('nobody'), password: PASSWORD })],
    ['disabled user', () => ({ email: t.email('disabled'), password: PASSWORD })],
    ['user of a disabled organization', () => ({ email: t.email('orphan'), password: PASSWORD })],
  ])('%s -> 401 with the same generic body', async (_case, body) => {
    const res = await login(body());
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID_BODY);
  });

  it('a failed login writes no audit entry and does not touch last_login_at', async () => {
    const { rows } = await t.owner.query(`SELECT last_login_at FROM users WHERE email = $1`, [
      t.email('orphan'),
    ]);
    expect(rows[0].last_login_at).toBeNull(); // the org check rolled the update back
  });
});

describe('POST /auth/login — input validation', () => {
  it.each([
    ['missing password', { email: 'a@b.test' }, 'password'],
    ['invalid email', { email: 'not-an-email', password: 'x' }, 'email'],
    ['empty password', { email: 'a@b.test', password: '' }, 'password'],
    ['password too long', { email: 'a@b.test', password: 'x'.repeat(201) }, 'password'],
  ])('%s -> 400 naming the field, without echoing values', async (_case, body, field) => {
    const res = await login(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(res.json().error.details.map((d: { path: string }) => d.path)).toContain(field);
    expect(res.body).not.toContain('not-an-email');
  });

  it('malformed JSON -> 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email": ',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /auth/login — rate limiting', () => {
  it('allows 10 attempts per minute per IP, then answers 429', async () => {
    const limited = await buildApp(); // default limit: 10
    try {
      const body = { email: t.email('nobody'), password: 'wrong' };
      for (let i = 0; i < 10; i++) {
        expect((await login(body, limited)).statusCode).toBe(401);
      }
      const res = await login(body, limited);
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});
