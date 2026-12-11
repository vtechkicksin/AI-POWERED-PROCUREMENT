import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextNumber } from '../src/core/counters.js';
import { pool } from '../src/db/pool.js';
import {
  orgCounters,
  purchaseRequestEvents,
  purchaseRequestItems,
  purchaseRequests,
} from '../src/db/schema/index.js';
import { withTenant, type TenantContext } from '../src/db/tenant.js';
import { createTestDb, expectDbError } from './helpers/db.js';

/**
 * Purchase request tables and document numbering: database rules (owner connection,
 * rolled back), same-organization links, tenant isolation, and the counter.
 */
const t = createTestDb('prschema');
let orgA: string;
let orgB: string;
let userA: string;
let userB: string;
let supplierA: string;
let supplierB: string;
let productB: string;
let prA: string;
let prB: string;
const YEAR = new Date().getFullYear();

/** Builds "INSERT INTO table (a, b) VALUES ($1, $2)" from a row object. */
function insertSql(table: string, row: Record<string, unknown>, returning = '') {
  const cols = Object.keys(row);
  return {
    text: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ${returning}`,
    values: Object.values(row),
  };
}
const insertId = async (table: string, row: Record<string, unknown>) =>
  (await t.owner.query<{ id: string }>(insertSql(table, row, 'RETURNING id'))).rows[0]!.id;

const insertPr = (orgId: string, requesterId: string, extra: Record<string, unknown> = {}) =>
  insertId('purchase_requests', {
    org_id: orgId,
    requester_id: requesterId,
    number: `PR-${YEAR}-9999`,
    title: 'Laptops',
    ...extra,
  });

const insertItem = (extra: Record<string, unknown> = {}) =>
  insertId('purchase_request_items', {
    org_id: orgA,
    purchase_request_id: prA,
    line_no: 1,
    description: 'Laptop',
    quantity: '2',
    estimated_unit_price: '1200.00',
    ...extra,
  });

async function inRolledBackTx(fn: () => Promise<void>): Promise<void> {
  await t.owner.query('BEGIN');
  try {
    await fn();
  } finally {
    await t.owner.query('ROLLBACK');
  }
}

const asOrg = (orgId: string): TenantContext => ({ orgId, isSuperAdmin: false });

beforeAll(async () => {
  await t.connect();
  orgA = await t.createOrg('a');
  orgB = await t.createOrg('b');
  userA = await t.createUser({ orgId: orgA, localPart: 'emp-a', role: 'employee' });
  userB = await t.createUser({ orgId: orgB, localPart: 'emp-b', role: 'employee' });
  supplierA = await insertId('suppliers', { org_id: orgA, name: 'Supplier A' });
  supplierB = await insertId('suppliers', { org_id: orgB, name: 'Supplier B' });
  productB = await insertId('supplier_products', {
    org_id: orgB,
    supplier_id: supplierB,
    sku: 'SKU-B',
    name: 'B product',
    unit_price: '1.00',
  });
  prA = await insertPr(orgA, userA, { number: `PR-${YEAR}-0500` });
  prB = await insertPr(orgB, userB, { number: `PR-${YEAR}-0500` }); // same number, other org: fine
  for (const [org, pr, user] of [
    [orgA, prA, userA],
    [orgB, prB, userB],
  ]) {
    await t.owner.query(
      insertSql('purchase_request_items', {
        org_id: org,
        purchase_request_id: pr,
        line_no: 1,
        description: 'Item',
        quantity: '1',
        estimated_unit_price: '10.00',
      }),
    );
    await t.owner.query(
      insertSql('purchase_request_events', {
        org_id: org,
        purchase_request_id: pr,
        to_status: 'draft',
        actor_user_id: user,
      }),
    );
  }
});

afterAll(async () => {
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('purchase_requests: database rules', () => {
  it('defaults: draft, normal priority, USD, total 0', async () => {
    const { rows } = await t.owner.query(
      'SELECT status, priority, currency, estimated_total FROM purchase_requests WHERE id = $1',
      [prA],
    );
    expect(rows[0]).toEqual({
      status: 'draft',
      priority: 'normal',
      currency: 'USD',
      estimated_total: '0.00',
    });
  });

  it.each([
    ['a malformed number', { number: 'PR-26-1' }, /number_format/],
    ['a duplicate number in the same org', { number: `PR-${YEAR}-0500` }, /org_number_uq/],
    ['an unknown status', { status: 'paid' }, /purchase_request_status/],
    ['an unknown priority', { priority: 'asap' }, /priority/],
    ['a negative total', { estimated_total: '-1' }, /total_nonnegative/],
    ['a lowercase currency', { currency: 'eur' }, /currency_format/],
  ])('rejects %s', async (_case, extra, error) => {
    await inRolledBackTx(async () => {
      await expect(insertPr(orgA, userA, extra)).rejects.toThrow(error);
    });
  });
});

describe('purchase_request_items: database rules', () => {
  it.each([
    ['a zero quantity', { line_no: 2, quantity: '0' }, /quantity_positive/],
    ['a negative price', { line_no: 2, estimated_unit_price: '-0.01' }, /price_nonnegative/],
    ['line number 0', { line_no: 0 }, /line_positive/],
    ['a duplicate line number', { line_no: 1 }, /line_uq/],
  ])('rejects %s', async (_case, extra, error) => {
    await inRolledBackTx(async () => {
      await expect(insertItem(extra)).rejects.toThrow(error);
    });
  });
});

describe('links never cross organizations (composite foreign keys)', () => {
  it.each([
    [
      'a requester from org B',
      () => insertPr(orgA, userB, { number: `PR-${YEAR}-0001` }),
      /requester_fk/,
    ],
    [
      'a preferred supplier from org B',
      () => insertPr(orgA, userA, { number: `PR-${YEAR}-0001`, preferred_supplier_id: supplierB }),
      /preferred_supplier_fk/,
    ],
    [
      'an item for org B’s request',
      () => insertItem({ purchase_request_id: prB, line_no: 2 }),
      /request_fk/,
    ],
    [
      'a product from org B',
      () => insertItem({ supplier_product_id: productB, line_no: 2 }),
      /product_fk/,
    ],
    [
      'an event by a user from org B',
      () =>
        insertId('purchase_request_events', {
          org_id: orgA,
          purchase_request_id: prA,
          to_status: 'submitted',
          actor_user_id: userB,
        }),
      /actor_fk/,
    ],
  ])('rejects %s', async (_case, insert, error) => {
    await inRolledBackTx(async () => {
      await expect(insert()).rejects.toThrow(error);
    });
  });

  it('accepts same-org links, and a system event with no actor', async () => {
    await inRolledBackTx(async () => {
      await insertPr(orgA, userA, { number: `PR-${YEAR}-0001`, preferred_supplier_id: supplierA });
      await insertId('purchase_request_events', {
        org_id: orgA,
        purchase_request_id: prA,
        to_status: 'in_review',
        actor_user_id: null,
      });
    });
  });

  it('deleting a request deletes its items and events (cascade)', async () => {
    await inRolledBackTx(async () => {
      await t.owner.query('DELETE FROM purchase_requests WHERE id = $1', [prA]);
      const { rows } = await t.owner.query(
        `SELECT (SELECT count(*) FROM purchase_request_items WHERE purchase_request_id = $1)
              + (SELECT count(*) FROM purchase_request_events WHERE purchase_request_id = $1) AS n`,
        [prA],
      );
      expect(Number(rows[0].n)).toBe(0);
    });
  });
});

describe('tenant isolation (app_user, RLS)', () => {
  it.each([
    ['purchase_requests', purchaseRequests],
    ['purchase_request_items', purchaseRequestItems],
    ['purchase_request_events', purchaseRequestEvents],
  ] as const)('org A sees only its own %s', async (_name, table) => {
    const rows = await withTenant(asOrg(orgA), (tx) =>
      tx.select({ orgId: table.orgId }).from(table),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.orgId))).toEqual(new Set([orgA]));
  });
});

describe('nextNumber (document numbering)', () => {
  it('counts up per organization: org A and org B each start at 0001', async () => {
    const a1 = await withTenant(asOrg(orgA), (tx) => nextNumber(tx, orgA, 'purchase_request'));
    const a2 = await withTenant(asOrg(orgA), (tx) => nextNumber(tx, orgA, 'purchase_request'));
    const b1 = await withTenant(asOrg(orgB), (tx) => nextNumber(tx, orgB, 'purchase_request'));
    expect([a1, a2, b1]).toEqual([`PR-${YEAR}-0001`, `PR-${YEAR}-0002`, `PR-${YEAR}-0001`]);
  });

  it('a rolled-back transaction gives its number back (no gaps)', async () => {
    await expect(
      withTenant(asOrg(orgA), async (tx) => {
        await nextNumber(tx, orgA, 'purchase_request'); // would be 0003
        throw new Error('saving the request failed');
      }),
    ).rejects.toThrow('saving the request failed');
    const next = await withTenant(asOrg(orgA), (tx) => nextNumber(tx, orgA, 'purchase_request'));
    expect(next).toBe(`PR-${YEAR}-0003`);
  });

  it('20 parallel calls get 20 different numbers, in sequence', async () => {
    const numbers = await Promise.all(
      Array.from({ length: 20 }, () =>
        withTenant(asOrg(orgB), (tx) => nextNumber(tx, orgB, 'purchase_request')),
      ),
    );
    // org B is at 0001 already, so these are 0002–0021.
    const expected = Array.from(
      { length: 20 },
      (_, i) => `PR-${YEAR}-${String(i + 2).padStart(4, '0')}`,
    );
    expect([...numbers].sort()).toEqual(expected);
  });

  it('restarts each year: last year’s counter does not carry over', async () => {
    const orgC = await t.createOrg('c');
    await t.owner.query(
      `INSERT INTO org_counters (org_id, name, year, value) VALUES ($1, 'purchase_request', $2, 731)`,
      [orgC, YEAR - 1],
    );
    const n = await withTenant(asOrg(orgC), (tx) => nextNumber(tx, orgC, 'purchase_request'));
    expect(n).toBe(`PR-${YEAR}-0001`);
  });

  it('goes past 9999 without breaking the format', async () => {
    const orgD = await t.createOrg('d');
    await t.owner.query(
      `INSERT INTO org_counters (org_id, name, year, value) VALUES ($1, 'purchase_request', $2, 9999)`,
      [orgD, YEAR],
    );
    const n = await withTenant(asOrg(orgD), (tx) => nextNumber(tx, orgD, 'purchase_request'));
    expect(n).toBe(`PR-${YEAR}-10000`);
  });

  it('counters are tenant-isolated: org A cannot see or bump org B’s', async () => {
    const rows = await withTenant(asOrg(orgA), (tx) => tx.select().from(orgCounters));
    expect(rows.every((r) => r.orgId === orgA)).toBe(true);
    // Blocked by RLS: org A can't insert or update a counter row belonging to org B.
    await expectDbError(
      withTenant(asOrg(orgA), (tx) => nextNumber(tx, orgB, 'purchase_request')),
      /row-level security/,
    );
  });
});
