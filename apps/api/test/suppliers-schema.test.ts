import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import {
  supplierContacts,
  supplierDeliveries,
  supplierProducts,
  suppliers,
} from '../src/db/schema/index.js';
import { withTenant, type TenantContext } from '../src/db/tenant.js';
import { createTestDb, expectDbError } from './helpers/db.js';

/**
 * Supplier tables: database-level rules (owner connection, rolled back) and tenant
 * isolation (app_user through withTenant, like the API).
 */
const t = createTestDb('supschema');
let orgA: string;
let orgB: string;
let supplierA: string;
let supplierB: string;

/** Builds "INSERT INTO table (a, b) VALUES ($1, $2)" from a row object. */
function insertSql(table: string, row: Record<string, unknown>, returning = '') {
  const cols = Object.keys(row);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  return {
    text: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ${returning}`,
    values: Object.values(row),
  };
}

async function insertSupplier(orgId: string, name: string, extra: Record<string, unknown> = {}) {
  const { rows } = await t.owner.query<{ id: string }>(
    insertSql('suppliers', { org_id: orgId, name, ...extra }, 'RETURNING id'),
  );
  return rows[0]!.id;
}

async function inRolledBackTx(fn: () => Promise<void>): Promise<void> {
  await t.owner.query('BEGIN');
  try {
    await fn();
  } finally {
    await t.owner.query('ROLLBACK');
  }
}

beforeAll(async () => {
  await t.connect();
  orgA = await t.createOrg('a');
  orgB = await t.createOrg('b');
  supplierA = await insertSupplier(orgA, 'Steelco A');
  supplierB = await insertSupplier(orgB, 'Steelco B');
  // One child row of each kind per org, for the isolation tests.
  for (const [org, sup] of [
    [orgA, supplierA],
    [orgB, supplierB],
  ] as const) {
    const parent = { org_id: org, supplier_id: sup };
    await t.owner.query(
      insertSql('supplier_contacts', { ...parent, name: 'Contact', is_primary: true }),
    );
    await t.owner.query(
      insertSql('supplier_products', {
        ...parent,
        sku: 'SKU-1',
        name: 'Bolt',
        unit_price: '1250.50',
      }),
    );
    await t.owner.query(
      insertSql('supplier_deliveries', {
        ...parent,
        promised_date: '2026-01-10',
        delivered_date: '2026-01-09',
      }),
    );
  }
});

afterAll(async () => {
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('suppliers: database rules', () => {
  it.each([
    ['rating 0', { internal_rating: 0 }, /suppliers_rating_range/],
    ['rating 6', { internal_rating: 6 }, /suppliers_rating_range/],
    ['lowercase currency', { currency: 'usd' }, /suppliers_currency_format/],
    [
      'net terms with 0 days',
      { payment_terms: 'net', payment_terms_days: 0 },
      /payment_terms_days/,
    ],
    [
      'net terms over a year',
      { payment_terms: 'net', payment_terms_days: 400 },
      /payment_terms_days/,
    ],
    [
      'advance with days',
      { payment_terms: 'advance', payment_terms_days: 30 },
      /payment_terms_days/,
    ],
    ['unknown status', { status: 'deleted' }, /supplier_status/],
  ])('rejects %s', async (_case, extra, error) => {
    await inRolledBackTx(async () => {
      await expect(insertSupplier(orgA, 'Bad Supplier', extra)).rejects.toThrow(error);
    });
  });

  it.each([
    ['no rating, defaults (net 30, USD)', {}],
    [
      'rating 5, EUR, cash on delivery',
      { internal_rating: 5, currency: 'EUR', payment_terms: 'cod', payment_terms_days: 0 },
    ],
  ])('accepts %s', async (_case, extra) => {
    await inRolledBackTx(async () => {
      await expect(insertSupplier(orgA, 'Good Supplier', extra)).resolves.toBeTypeOf('string');
    });
  });

  it('rejects a duplicate name in the same org, ignoring case', async () => {
    await inRolledBackTx(async () => {
      await expect(insertSupplier(orgA, 'STEELCO a')).rejects.toThrow(/suppliers_org_name_uq/);
    });
  });

  it('allows the same name in another org', async () => {
    await inRolledBackTx(async () => {
      await expect(insertSupplier(orgB, 'Steelco A')).resolves.toBeTypeOf('string');
    });
  });
});

describe('supplier_products: database rules', () => {
  const insertProduct = (values: Record<string, unknown>) =>
    t.owner.query(
      insertSql('supplier_products', {
        org_id: orgA,
        supplier_id: supplierA,
        sku: 'SKU-X',
        name: 'Nut',
        unit_price: 1,
        ...values,
      }),
    );

  it.each([
    ['negative price', { unit_price: -1 }, /price_nonnegative/],
    ['negative lead time', { lead_time_days: -1 }, /lead_time_nonnegative/],
    ['zero minimum order', { min_order_qty: 0 }, /moq_positive/],
    ['unknown unit', { unit: 'bucket' }, /product_unit/],
    ['duplicate SKU (case-insensitive)', { sku: 'sku-1' }, /supplier_products_sku_uq/],
  ])('rejects %s', async (_case, values, error) => {
    await inRolledBackTx(async () => {
      await expect(insertProduct(values)).rejects.toThrow(error);
    });
  });
});

describe('supplier_contacts: one primary contact per supplier', () => {
  it('rejects a second primary contact, allows non-primary ones', async () => {
    await inRolledBackTx(async () => {
      const add = (isPrimary: boolean) =>
        t.owner.query(
          insertSql('supplier_contacts', {
            org_id: orgA,
            supplier_id: supplierA,
            name: 'X',
            is_primary: isPrimary,
          }),
        );
      await add(false);
      await add(false);
      await expect(add(true)).rejects.toThrow(/supplier_contacts_one_primary_uq/);
    });
  });
});

describe('cross-organization links are impossible (composite foreign key)', () => {
  it.each([
    ['contact', 'supplier_contacts', { name: 'X' }],
    ['product', 'supplier_products', { sku: 'S', name: 'X', unit_price: 1 }],
    ['delivery', 'supplier_deliveries', { promised_date: '2026-01-01' }],
  ])('a %s in org B cannot point at a supplier of org A', async (_case, table, row) => {
    await inRolledBackTx(async () => {
      await expect(
        t.owner.query(insertSql(table, { org_id: orgB, supplier_id: supplierA, ...row })),
      ).rejects.toThrow(/supplier_fk/);
    });
  });

  it('removing a supplier removes its contacts, products and deliveries (cascade)', async () => {
    await inRolledBackTx(async () => {
      await t.owner.query('DELETE FROM suppliers WHERE id = $1', [supplierA]);
      const { rows } = await t.owner.query(
        `SELECT (SELECT count(*) FROM supplier_contacts WHERE supplier_id = $1)
              + (SELECT count(*) FROM supplier_products WHERE supplier_id = $1)
              + (SELECT count(*) FROM supplier_deliveries WHERE supplier_id = $1) AS n`,
        [supplierA],
      );
      expect(Number(rows[0].n)).toBe(0);
    });
  });
});

describe('tenant isolation (app_user, RLS)', () => {
  const asA = (): TenantContext => ({ orgId: orgA, isSuperAdmin: false });

  it.each([
    ['suppliers', suppliers],
    ['supplier_contacts', supplierContacts],
    ['supplier_products', supplierProducts],
    ['supplier_deliveries', supplierDeliveries],
  ] as const)('org A sees only its own %s', async (_name, table) => {
    const rows = await withTenant(asA(), (tx) => tx.select({ orgId: table.orgId }).from(table));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.orgId))).toEqual(new Set([orgA]));
  });

  it("org A cannot attach a contact to org B's supplier, whichever org_id it claims", async () => {
    // Claiming org B: blocked by RLS (can't write into another org).
    await expectDbError(
      withTenant(asA(), (tx) =>
        tx.insert(supplierContacts).values({ orgId: orgB, supplierId: supplierB, name: 'X' }),
      ),
      /row-level security/,
    );
    // Claiming its own org A: blocked by the composite foreign key.
    await expectDbError(
      withTenant(asA(), (tx) =>
        tx.insert(supplierContacts).values({ orgId: orgA, supplierId: supplierB, name: 'X' }),
      ),
      /supplier_contacts_supplier_fk/,
    );
  });

  it('prices come back as exact strings, never floats', async () => {
    const [product] = await withTenant(asA(), (tx) =>
      tx
        .select({ unitPrice: supplierProducts.unitPrice })
        .from(supplierProducts)
        .where(eq(supplierProducts.supplierId, supplierA)),
    );
    expect(product!.unitPrice).toBe('1250.50');
  });
});
