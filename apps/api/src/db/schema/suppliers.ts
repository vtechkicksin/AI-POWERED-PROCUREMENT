import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  type PgColumn,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.js';

export const supplierStatusEnum = pgEnum('supplier_status', ['active', 'inactive', 'blocked']);
/** advance = pay before delivery, cod = cash on delivery, net = pay N days after invoice. */
export const paymentTermsEnum = pgEnum('payment_terms_type', ['advance', 'cod', 'net']);
export const productUnitEnum = pgEnum('product_unit', [
  'each',
  'kg',
  'g',
  't',
  'm',
  'm2',
  'm3',
  'l',
  'box',
  'set',
  'hour',
]);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    taxId: text('tax_id'), // fake data only
    email: text('email'),
    phone: text('phone'),
    website: text('website'),
    addressLine: text('address_line'),
    city: text('city'),
    country: text('country'),
    categories: text('categories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    paymentTerms: paymentTermsEnum('payment_terms').notNull().default('net'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    status: supplierStatusEnum('status').notNull().default('active'),
    /** Manual 1–5 rating by procurement. The computed performance score comes in 4.4. */
    internalRating: smallint('internal_rating'),
    notes: text('notes'),
    ...timestamps,
  },
  (t) => [
    // Lets child tables reference (id, org_id) together — see childOf() below.
    unique('suppliers_id_org_uq').on(t.id, t.orgId),
    // "Steelco" and "steelco" are the same supplier within one org; other orgs may reuse it.
    uniqueIndex('suppliers_org_name_uq').on(t.orgId, sql`lower(${t.name})`),
    index('suppliers_org_status_idx').on(t.orgId, t.status),
    index('suppliers_categories_idx').using('gin', t.categories),
    check('suppliers_rating_range', sql`${t.internalRating} BETWEEN 1 AND 5`),
    check('suppliers_currency_format', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    // net terms need a day count; advance / cash-on-delivery have none.
    check(
      'suppliers_payment_terms_days',
      sql`(${t.paymentTerms} = 'net' AND ${t.paymentTermsDays} BETWEEN 1 AND 365)
          OR (${t.paymentTerms} <> 'net' AND ${t.paymentTermsDays} = 0)`,
    ),
  ],
);

/**
 * Child tables carry their own org_id (so RLS applies to them directly) AND reference
 * the supplier by (supplier_id, org_id). The composite foreign key means the database
 * rejects a child row whose org differs from its supplier's org — a cross-tenant link
 * is impossible even if application code has a bug.
 */
const childOf = (name: string, cols: { supplierId: PgColumn; orgId: PgColumn }) =>
  foreignKey({
    name,
    columns: [cols.supplierId, cols.orgId],
    foreignColumns: [suppliers.id, suppliers.orgId],
  }).onDelete('cascade');

export const supplierContacts = pgTable(
  'supplier_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    title: text('title'),
    isPrimary: boolean('is_primary').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    childOf('supplier_contacts_supplier_fk', t),
    index('supplier_contacts_supplier_idx').on(t.supplierId),
    // At most one primary contact per supplier.
    uniqueIndex('supplier_contacts_one_primary_uq')
      .on(t.supplierId)
      .where(sql`${t.isPrimary}`),
  ],
);

export const supplierProducts = pgTable(
  'supplier_products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    category: text('category'),
    unit: productUnitEnum('unit').notNull().default('each'),
    // numeric, never float: Drizzle returns it as a string ("1250.50"), so JS never rounds it.
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    leadTimeDays: integer('lead_time_days'),
    // numeric(14,3): quantities can be fractional (2.5 kg).
    minOrderQty: numeric('min_order_qty', { precision: 14, scale: 3 }).notNull().default('1'),
    isAvailable: boolean('is_available').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    childOf('supplier_products_supplier_fk', t),
    // Referenced as (id, org_id) by purchase request items.
    unique('supplier_products_id_org_uq').on(t.id, t.orgId),
    uniqueIndex('supplier_products_sku_uq').on(t.supplierId, sql`lower(${t.sku})`),
    index('supplier_products_org_category_idx').on(t.orgId, t.category),
    check('supplier_products_price_nonnegative', sql`${t.unitPrice} >= 0`),
    check('supplier_products_lead_time_nonnegative', sql`${t.leadTimeDays} >= 0`),
    check('supplier_products_moq_positive', sql`${t.minOrderQty} > 0`),
  ],
);

/** Delivery history: the input for on-time / quality metrics (4.4). */
export const supplierDeliveries = pgTable(
  'supplier_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    // Linked to purchase orders once they exist (Task 13).
    promisedDate: date('promised_date').notNull(),
    deliveredDate: date('delivered_date'), // NULL = not delivered yet
    qualityIssue: boolean('quality_issue').notNull().default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    childOf('supplier_deliveries_supplier_fk', t),
    index('supplier_deliveries_supplier_promised_idx').on(t.supplierId, t.promisedDate),
  ],
);

export type Supplier = typeof suppliers.$inferSelect;
export type NewSupplier = typeof suppliers.$inferInsert;
export type SupplierContact = typeof supplierContacts.$inferSelect;
export type SupplierProduct = typeof supplierProducts.$inferSelect;
export type SupplierDelivery = typeof supplierDeliveries.$inferSelect;
