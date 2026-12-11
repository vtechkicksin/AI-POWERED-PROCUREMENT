import type { Role } from '@procurement/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

/** E4 wrap-up: concurrency, per-role visibility, size limits and update side effects. */
const t = createTestDb('suphard');
let app: FastifyInstance;
const tokens = {} as Record<Role, string>;
let supplierId: string;

type Method = 'GET' | 'POST' | 'PATCH';
const req = (method: Method, url: string, token = tokens.procurement_manager, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  await t.connect();
  app = await buildApp();
  const orgId = await t.createOrg('a');
  for (const role of ['org_admin', 'procurement_manager', 'employee', 'approver'] as const) {
    const sub = await t.createUser({ orgId, localPart: role, role });
    tokens[role] = app.jwt.sign({ sub, orgId, role });
  }
  const rootId = await t.createUser({ orgId: null, localPart: 'root', role: 'super_admin' });
  tokens.super_admin = app.jwt.sign({ sub: rootId, orgId: null, role: 'super_admin' });

  const res = await req('POST', '/suppliers', undefined, {
    name: 'Hardening Supplier',
    internalRating: 3,
    notes: 'internal note',
  });
  supplierId = res.json().supplier.id;
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('concurrent "make primary" requests', () => {
  it('never answer 500: one wins, the other gets 409 (or both succeed in turn)', async () => {
    // Several rounds, because a race only shows up when the two requests overlap.
    for (let round = 0; round < 10; round++) {
      const statuses = (
        await Promise.all(
          ['A', 'B'].map((n) =>
            req('POST', `/suppliers/${supplierId}/contacts`, undefined, {
              name: `Primary ${round}${n}`,
              isPrimary: true,
            }),
          ),
        )
      ).map((r) => r.statusCode);

      expect(statuses).not.toContain(500);
      expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
      expect(statuses).toContain(201);
    }

    const { supplier } = (await req('GET', `/suppliers/${supplierId}`)).json();
    expect(supplier.contacts.filter((c: { isPrimary: boolean }) => c.isPrimary)).toHaveLength(1);
  });
});

describe('who sees the internal rating and notes', () => {
  it.each([
    ['procurement_manager', true],
    ['org_admin', false],
    ['approver', false],
    ['employee', false],
  ] as const)('%s -> visible: %s', async (role, visible) => {
    const res = await req('GET', `/suppliers/${supplierId}`, tokens[role]);
    expect(res.statusCode).toBe(200);
    const { supplier } = res.json();
    expect('internalRating' in supplier).toBe(visible);
    expect('notes' in supplier).toBe(visible);
  });

  it('super_admin (platform only) cannot read suppliers at all', async () => {
    expect((await req('GET', `/suppliers/${supplierId}`, tokens.super_admin)).statusCode).toBe(403);
  });
});

describe('money and quantity limits (numeric(14,2) / numeric(14,3))', () => {
  let n = 0;
  const addProduct = (fields: object) =>
    req('POST', `/suppliers/${supplierId}/products`, undefined, {
      sku: `LIMIT-${++n}`,
      name: 'Limit test',
      unitPrice: '1.00',
      ...fields,
    });

  it.each([
    ['the largest price', { unitPrice: '999999999999.99' }, 201],
    ['a free item', { unitPrice: '0' }, 201],
    ['13 integer digits', { unitPrice: '1000000000000' }, 400],
    ['a price with a comma', { unitPrice: '1,250.50' }, 400],
    ['the smallest quantity', { minOrderQty: '0.001' }, 201],
    ['a zero quantity', { minOrderQty: '0.000' }, 400],
    ['four decimals', { minOrderQty: '0.0001' }, 400],
    ['12 integer digits of quantity', { minOrderQty: '100000000000' }, 400],
  ])('%s -> %s', async (_case, fields, status) => {
    const res = await addProduct(fields);
    expect(res.statusCode).toBe(status);
    if (status === 201) {
      // Stored exactly, no rounding on the way in or out.
      const [key, value] = Object.entries(fields)[0]!;
      expect(Number(res.json().product[key])).toBe(Number(value));
    }
  });
});

describe('updates change only what was sent', () => {
  it('PATCH bumps updatedAt but keeps createdAt', async () => {
    const before = (await req('GET', `/suppliers/${supplierId}`)).json().supplier;
    await new Promise((r) => setTimeout(r, 20));
    const after = (
      await req('PATCH', `/suppliers/${supplierId}`, undefined, { city: 'Lyon' })
    ).json().supplier;

    expect(after.createdAt).toBe(before.createdAt);
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(
      new Date(before.updatedAt).getTime(),
    );
    expect(after).toMatchObject({ name: before.name, internalRating: before.internalRating });
  });

  it('a price change leaves the other product fields alone', async () => {
    const created = (
      await req('POST', `/suppliers/${supplierId}/products`, undefined, {
        sku: 'KEEP-1',
        name: 'Keep me',
        unit: 'kg',
        unitPrice: '10.00',
        leadTimeDays: 5,
        minOrderQty: '2.5',
      })
    ).json().product;

    const updated = (
      await req('PATCH', `/suppliers/${supplierId}/products/${created.id}`, undefined, {
        unitPrice: '11.00',
      })
    ).json().product;

    expect(updated).toEqual({ ...created, unitPrice: '11.00' });
  });
});
