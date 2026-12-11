import { hasPermission, ROLES, type Permission, type Role } from '@procurement/shared';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

/**
 * Who may call each endpoint. EVERY route the app registers must be listed here —
 * the "inventory" test below fails for any route that is missing, so adding an endpoint
 * forces an explicit access decision.
 *
 *   'public'        — no token needed
 *   'authenticated' — any logged-in user
 *   a Permission    — only roles that have it (packages/shared/src/permissions.ts)
 */
type Access = 'public' | 'authenticated' | Permission;

const ROUTES: { method: HTTPMethods; url: string; access: Access }[] = [
  { method: 'GET', url: '/health', access: 'public' },
  { method: 'POST', url: '/auth/login', access: 'public' },
  { method: 'GET', url: '/auth/me', access: 'authenticated' },
  { method: 'GET', url: '/organizations', access: 'org.manage' },
  { method: 'POST', url: '/organizations', access: 'org.manage' },
  { method: 'PATCH', url: '/organizations/:id', access: 'org.manage' },
  { method: 'GET', url: '/users', access: 'user.manage' },
  { method: 'POST', url: '/users', access: 'user.manage' },
  { method: 'PATCH', url: '/users/:id', access: 'user.manage' },
  { method: 'GET', url: '/audit-log', access: 'audit.read' },
  { method: 'GET', url: '/suppliers', access: 'supplier.read' },
  { method: 'GET', url: '/suppliers/:id', access: 'supplier.read' },
  { method: 'GET', url: '/suppliers/:id/performance', access: 'supplier.read' },
  { method: 'POST', url: '/suppliers', access: 'supplier.manage' },
  { method: 'PATCH', url: '/suppliers/:id', access: 'supplier.manage' },
  { method: 'POST', url: '/suppliers/:id/contacts', access: 'supplier.manage' },
  { method: 'PATCH', url: '/suppliers/:id/contacts/:contactId', access: 'supplier.manage' },
  { method: 'DELETE', url: '/suppliers/:id/contacts/:contactId', access: 'supplier.manage' },
  { method: 'POST', url: '/suppliers/:id/products', access: 'supplier.manage' },
  { method: 'PATCH', url: '/suppliers/:id/products/:productId', access: 'supplier.manage' },
];

const routeKey = (method: string, url: string) => `${method} ${url}`;
const isAllowed = (role: Role, access: Access) =>
  access === 'public' || access === 'authenticated' || hasPermission(role, access);

// A well-formed ID that matches nothing, so allowed calls can never touch real data.
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const t = createTestDb('access');
const registered: string[] = [];
const tokens = {} as Record<Role, string>;
let app: FastifyInstance;

/**
 * Calls a route with deliberately INVALID input: an empty body and an unknown ID.
 * Roles that pass the access check are then stopped by validation (400) or lookup (404),
 * so this test never creates or changes data. Access checks run in preHandler,
 * i.e. BEFORE the handler reads any input.
 */
const call = (method: HTTPMethods, url: string, token?: string) =>
  app.inject({
    method,
    url: url.replace(/:\w+/g, UNKNOWN_ID), // every path parameter (:id, :contactId, ...)
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(method === 'POST' || method === 'PATCH' ? { payload: {} } : {}),
  });

beforeAll(async () => {
  await t.connect();
  app = await buildApp({
    loginRateLimitMax: 1000,
    onRoute: (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      // Fastify auto-adds HEAD for every GET; it's covered by the GET entry.
      for (const m of methods) if (m !== 'HEAD') registered.push(routeKey(m, route.url));
    },
  });
  await app.ready();

  const orgId = await t.createOrg('acme');
  for (const role of ROLES) {
    const isSuper = role === 'super_admin';
    const id = await t.createUser({ orgId: isSuper ? null : orgId, localPart: role, role });
    tokens[role] = app.jwt.sign({ sub: id, orgId: isSuper ? null : orgId, role });
  }
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('route inventory', () => {
  it('every registered route has an access rule in this table', () => {
    const declared = new Set(ROUTES.map((r) => routeKey(r.method, r.url)));
    const undeclared = registered.filter((key) => !declared.has(key));
    expect(undeclared).toEqual([]);
  });

  it('the table lists no route that does not exist', () => {
    const stale = ROUTES.map((r) => routeKey(r.method, r.url)).filter(
      (key) => !registered.includes(key),
    );
    expect(stale).toEqual([]);
  });
});

describe('no token', () => {
  it.each(ROUTES.filter((r) => r.access !== 'public'))(
    '$method $url -> 401',
    async ({ method, url }) => {
      expect((await call(method, url)).statusCode).toBe(401);
    },
  );

  it.each(ROUTES.filter((r) => r.access === 'public'))(
    '$method $url is reachable without a token',
    async ({ method, url }) => {
      expect([200, 400]).toContain((await call(method, url)).statusCode);
    },
  );
});

describe('every role x every protected endpoint', () => {
  const cases = ROUTES.filter((r) => r.access !== 'public').flatMap((r) =>
    ROLES.map((role) => ({ ...r, role, allowed: isAllowed(role, r.access) })),
  );

  it.each(cases)(
    '$method $url as $role -> allowed: $allowed',
    async ({ method, url, role, allowed }) => {
      const { statusCode } = await call(method, url, tokens[role]);
      if (allowed) {
        // Past the access check: only validation, not-found or success are acceptable.
        expect([200, 400, 404]).toContain(statusCode);
      } else {
        expect(statusCode).toBe(403);
      }
    },
  );
});
