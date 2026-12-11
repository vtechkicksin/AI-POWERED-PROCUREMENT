import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

const t = createTestDb('supapi');

let app: FastifyInstance;
let pmA: string; // procurement_manager, org A
let employeeA: string;
let pmB: string; // procurement_manager, org B
let supplierId: string;
let otherSupplierId: string;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const req = (method: Method, url: string, token: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

const newSupplier = (name: string, extra: object = {}) => ({
  name,
  email: 'sales@example.test',
  categories: ['Steel', 'fasteners'],
  internalRating: 4,
  notes: 'Reliable but slow to answer',
  ...extra,
});

beforeAll(async () => {
  await t.connect();
  app = await buildApp();
  const orgA = await t.createOrg('a');
  const orgB = await t.createOrg('b');
  const sign = async (orgId: string, local: string, role: 'procurement_manager' | 'employee') =>
    app.jwt.sign({ sub: await t.createUser({ orgId, localPart: local, role }), orgId, role });
  pmA = await sign(orgA, 'pm-a', 'procurement_manager');
  employeeA = await sign(orgA, 'emp-a', 'employee');
  pmB = await sign(orgB, 'pm-b', 'procurement_manager');
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('POST /suppliers', () => {
  it('creates a supplier with contacts in one go, applying defaults', async () => {
    const res = await req(
      'POST',
      '/suppliers',
      pmA,
      newSupplier('Acme Steel', {
        contacts: [
          { name: 'Rita Sales', email: 'rita@example.test', isPrimary: true },
          { name: 'Tom Support' },
        ],
      }),
    );
    expect(res.statusCode).toBe(201);
    const { supplier } = res.json();
    supplierId = supplier.id;
    expect(supplier).toMatchObject({
      name: 'Acme Steel',
      categories: ['steel', 'fasteners'], // normalized to lowercase
      paymentTerms: 'net',
      paymentTermsDays: 30,
      currency: 'USD',
      status: 'active',
      internalRating: 4,
    });
    expect(supplier.contacts).toHaveLength(2);
    expect(supplier.contacts.filter((c: { isPrimary: boolean }) => c.isPrimary)).toHaveLength(1);
  });

  it('defaults payment days to 0 for advance / cash-on-delivery terms', async () => {
    const res = await req(
      'POST',
      '/suppliers',
      pmA,
      newSupplier('Cash Co', { paymentTerms: 'cod' }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().supplier.paymentTermsDays).toBe(0);
    otherSupplierId = res.json().supplier.id;
  });

  it.each([
    ['net terms with 0 days', { paymentTerms: 'net', paymentTermsDays: 0 }, 'paymentTermsDays'],
    ['lowercase currency', { currency: 'usd' }, 'currency'],
    ['rating out of range', { internalRating: 9 }, 'internalRating'],
    [
      'two primary contacts',
      {
        contacts: [
          { name: 'A', isPrimary: true },
          { name: 'B', isPrimary: true },
        ],
      },
      'contacts',
    ],
  ])('%s -> 400 naming the field', async (_case, extra, field) => {
    const res = await req('POST', '/suppliers', pmA, newSupplier('Invalid Co', extra));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.map((d: { path: string }) => d.path)).toContain(field);
  });

  it('rejects a duplicate name in the same organization (any case) with 409', async () => {
    const res = await req('POST', '/suppliers', pmA, newSupplier('ACME steel'));
    expect(res.statusCode).toBe(409);
  });

  it('allows the same name in another organization', async () => {
    const res = await req('POST', '/suppliers', pmB, newSupplier('Acme Steel'));
    expect(res.statusCode).toBe(201);
  });
});

describe('reading suppliers', () => {
  it('a procurement manager sees internal rating and notes', async () => {
    const res = await req('GET', `/suppliers/${supplierId}`, pmA);
    expect(res.json().supplier).toMatchObject({
      internalRating: 4,
      notes: 'Reliable but slow to answer',
    });
  });

  it('an employee (read-only) does not, in the detail or the list', async () => {
    const detail = (await req('GET', `/suppliers/${supplierId}`, employeeA)).json().supplier;
    expect(detail.name).toBe('Acme Steel');
    expect(detail).not.toHaveProperty('internalRating');
    expect(detail).not.toHaveProperty('notes');

    const list = (await req('GET', '/suppliers', employeeA)).json();
    expect(list.items.length).toBe(2);
    for (const s of list.items) {
      expect(s).not.toHaveProperty('internalRating');
      expect(s).not.toHaveProperty('notes');
    }
  });

  it("another organization cannot see or touch org A's supplier (404)", async () => {
    const names = (await req('GET', '/suppliers', pmB))
      .json()
      .items.map((s: { id: string }) => s.id);
    expect(names).not.toContain(supplierId);

    expect((await req('GET', `/suppliers/${supplierId}`, pmB)).statusCode).toBe(404);
    expect((await req('PATCH', `/suppliers/${supplierId}`, pmB, { name: 'x1' })).statusCode).toBe(
      404,
    );
    expect(
      (await req('POST', `/suppliers/${supplierId}/contacts`, pmB, { name: 'Spy' })).statusCode,
    ).toBe(404);
  });
});

describe('PATCH /suppliers/:id', () => {
  it('deactivates a supplier (there is no delete)', async () => {
    const res = await req('PATCH', `/suppliers/${otherSupplierId}`, pmA, { status: 'inactive' });
    expect(res.statusCode).toBe(200);
    expect(res.json().supplier.status).toBe('inactive');
    expect((await req('DELETE', `/suppliers/${otherSupplierId}`, pmA)).statusCode).toBe(404);
  });

  it('checks payment terms against the merged result (advance while days stay 30 -> 400)', async () => {
    const bad = await req('PATCH', `/suppliers/${supplierId}`, pmA, { paymentTerms: 'advance' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details[0].path).toBe('paymentTermsDays');

    const good = await req('PATCH', `/suppliers/${supplierId}`, pmA, {
      paymentTerms: 'advance',
      paymentTermsDays: 0,
    });
    expect(good.statusCode).toBe(200);
  });

  it('rejects unknown fields', async () => {
    const res = await req('PATCH', `/suppliers/${supplierId}`, pmA, { orgId: 'x' });
    expect(res.statusCode).toBe(400);
  });
});

describe('contacts', () => {
  const contacts = async () =>
    (await req('GET', `/suppliers/${supplierId}`, pmA)).json().supplier.contacts as {
      id: string;
      name: string;
      isPrimary: boolean;
    }[];

  it('adding a new primary contact replaces the old primary', async () => {
    const res = await req('POST', `/suppliers/${supplierId}/contacts`, pmA, {
      name: 'New Boss',
      isPrimary: true,
    });
    expect(res.statusCode).toBe(201);
    const primaries = (await contacts()).filter((c) => c.isPrimary).map((c) => c.name);
    expect(primaries).toEqual(['New Boss']);
  });

  it('making an existing contact primary switches the primary', async () => {
    const tom = (await contacts()).find((c) => c.name === 'Tom Support')!;
    const res = await req('PATCH', `/suppliers/${supplierId}/contacts/${tom.id}`, pmA, {
      isPrimary: true,
    });
    expect(res.statusCode).toBe(200);
    expect((await contacts()).filter((c) => c.isPrimary).map((c) => c.name)).toEqual([
      'Tom Support',
    ]);
  });

  it("a contact can't be reached through another supplier's URL (404)", async () => {
    const tom = (await contacts()).find((c) => c.name === 'Tom Support')!;
    const res = await req('PATCH', `/suppliers/${otherSupplierId}/contacts/${tom.id}`, pmA, {
      name: 'x',
    });
    expect(res.statusCode).toBe(404);
  });

  it('deletes a contact (204), and a second delete is 404', async () => {
    const rita = (await contacts()).find((c) => c.name === 'Rita Sales')!;
    const url = `/suppliers/${supplierId}/contacts/${rita.id}`;
    expect((await req('DELETE', url, pmA)).statusCode).toBe(204);
    expect((await req('DELETE', url, pmA)).statusCode).toBe(404);
  });
});

describe('products', () => {
  let productId: string;

  it('adds a product; the price round-trips as an exact decimal string', async () => {
    const res = await req('POST', `/suppliers/${supplierId}/products`, pmA, {
      sku: 'BOLT-M8',
      name: 'Bolt M8',
      unit: 'box',
      unitPrice: '1250.50',
      leadTimeDays: 7,
      minOrderQty: '2.5',
    });
    expect(res.statusCode).toBe(201);
    productId = res.json().product.id;
    expect(res.json().product).toMatchObject({
      unitPrice: '1250.50',
      minOrderQty: '2.500',
      isAvailable: true,
    });
  });

  it.each([
    ['a JSON number (float)', { unitPrice: 1250.5 }],
    ['three decimals', { unitPrice: '12.345' }],
    ['negative', { unitPrice: '-1.00' }],
  ])('rejects a price given as %s', async (_case, price) => {
    const res = await req('POST', `/suppliers/${supplierId}/products`, pmA, {
      sku: 'X-1',
      name: 'X',
      ...price,
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a duplicate SKU for the same supplier (any case) with 409', async () => {
    const res = await req('POST', `/suppliers/${supplierId}/products`, pmA, {
      sku: 'bolt-m8',
      name: 'Dup',
      unitPrice: '1.00',
    });
    expect(res.statusCode).toBe(409);
  });

  it('updates a product, and retires it with isAvailable=false', async () => {
    const res = await req('PATCH', `/suppliers/${supplierId}/products/${productId}`, pmA, {
      unitPrice: '1199.99',
      isAvailable: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().product).toMatchObject({ unitPrice: '1199.99', isAvailable: false });
  });

  it("a product can't be reached through another supplier's URL (404)", async () => {
    const res = await req('PATCH', `/suppliers/${otherSupplierId}/products/${productId}`, pmA, {
      name: 'x',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('audit trail', () => {
  it('records supplier, contact and product changes with field names only', async () => {
    const { rows } = await t.owner.query(
      `SELECT action, metadata FROM audit_log a JOIN organizations o ON o.id = a.org_id
       WHERE o.slug = 'supapi-a' AND action LIKE 'supplier%' ORDER BY a.created_at`,
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'supplier.created',
        'supplier.updated',
        'supplier_contact.created',
        'supplier_contact.updated',
        'supplier_contact.deleted',
        'supplier_product.created',
        'supplier_product.updated',
      ]),
    );
    const productUpdate = rows.find((r) => r.action === 'supplier_product.updated');
    expect(productUpdate.metadata.changedFields).toEqual(['isAvailable', 'unitPrice']);
    expect(JSON.stringify(rows)).not.toContain('1199.99'); // values never stored
  });
});
