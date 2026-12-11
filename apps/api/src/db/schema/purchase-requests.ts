import { sql } from 'drizzle-orm';
import {
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.js';
import { productUnitEnum, supplierProducts, suppliers } from './suppliers.js';
import { users } from './users.js';

/**
 * The column only allows these values; WHICH change is allowed WHEN
 * (draft -> submitted, …) is the state machine's job (5.2).
 */
export const PURCHASE_REQUEST_STATUSES = [
  'draft',
  'submitted',
  'in_review',
  'approved',
  'rejected',
  'cancelled',
  'ordered',
] as const;
export const purchaseRequestStatusEnum = pgEnum(
  'purchase_request_status',
  PURCHASE_REQUEST_STATUSES,
);
export const priorityEnum = pgEnum('priority', ['low', 'normal', 'high', 'urgent']);

export const purchaseRequests = pgTable(
  'purchase_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** PR-2026-0001: unique per organization, from org_counters. */
    number: text('number').notNull(),
    requesterId: uuid('requester_id').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    justification: text('justification'),
    department: text('department'),
    category: text('category'),
    priority: priorityEnum('priority').notNull().default('normal'),
    neededBy: date('needed_by'),
    currency: char('currency', { length: 3 }).notNull().default('USD'),
    /** Sum of item quantity × estimated unit price, kept up to date by the app (5.3). */
    estimatedTotal: numeric('estimated_total', { precision: 14, scale: 2 }).notNull().default('0'),
    preferredSupplierId: uuid('preferred_supplier_id'),
    status: purchaseRequestStatusEnum('status').notNull().default('draft'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique('purchase_requests_id_org_uq').on(t.id, t.orgId),
    unique('purchase_requests_org_number_uq').on(t.orgId, t.number),
    // Same-organization links: the database rejects a requester or supplier from another org.
    foreignKey({
      name: 'purchase_requests_requester_fk',
      columns: [t.requesterId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }),
    foreignKey({
      name: 'purchase_requests_preferred_supplier_fk',
      columns: [t.preferredSupplierId, t.orgId],
      foreignColumns: [suppliers.id, suppliers.orgId],
    }),
    index('purchase_requests_org_status_idx').on(t.orgId, t.status),
    index('purchase_requests_org_requester_idx').on(t.orgId, t.requesterId),
    index('purchase_requests_org_created_idx').on(t.orgId, t.createdAt.desc()),
    check('purchase_requests_number_format', sql`${t.number} ~ '^PR-[0-9]{4}-[0-9]{4,}$'`),
    check('purchase_requests_currency_format', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('purchase_requests_total_nonnegative', sql`${t.estimatedTotal} >= 0`),
  ],
);

export const purchaseRequestItems = pgTable(
  'purchase_request_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    purchaseRequestId: uuid('purchase_request_id').notNull(),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
    unit: productUnitEnum('unit').notNull().default('each'),
    estimatedUnitPrice: numeric('estimated_unit_price', { precision: 14, scale: 2 }).notNull(),
    /** Optional: the catalogue product this line refers to. */
    supplierProductId: uuid('supplier_product_id'),
  },
  (t) => [
    foreignKey({
      name: 'purchase_request_items_request_fk',
      columns: [t.purchaseRequestId, t.orgId],
      foreignColumns: [purchaseRequests.id, purchaseRequests.orgId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_request_items_product_fk',
      columns: [t.supplierProductId, t.orgId],
      foreignColumns: [supplierProducts.id, supplierProducts.orgId],
    }),
    unique('purchase_request_items_line_uq').on(t.purchaseRequestId, t.lineNo),
    check('purchase_request_items_line_positive', sql`${t.lineNo} > 0`),
    check('purchase_request_items_quantity_positive', sql`${t.quantity} > 0`),
    check('purchase_request_items_price_nonnegative', sql`${t.estimatedUnitPrice} >= 0`),
  ],
);

/** Status history: one row per change (from_status NULL = created). Written by 5.2. */
export const purchaseRequestEvents = pgTable(
  'purchase_request_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    purchaseRequestId: uuid('purchase_request_id').notNull(),
    fromStatus: purchaseRequestStatusEnum('from_status'),
    toStatus: purchaseRequestStatusEnum('to_status').notNull(),
    /** NULL = done by the system (e.g. a workflow step), not a person. */
    actorUserId: uuid('actor_user_id'),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'purchase_request_events_request_fk',
      columns: [t.purchaseRequestId, t.orgId],
      foreignColumns: [purchaseRequests.id, purchaseRequests.orgId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_request_events_actor_fk',
      columns: [t.actorUserId, t.orgId],
      foreignColumns: [users.id, users.orgId],
    }),
    index('purchase_request_events_request_idx').on(t.purchaseRequestId, t.createdAt),
  ],
);

export type PurchaseRequest = typeof purchaseRequests.$inferSelect;
export type PurchaseRequestItem = typeof purchaseRequestItems.$inferSelect;
export type PurchaseRequestEvent = typeof purchaseRequestEvents.$inferSelect;
export type PurchaseRequestStatus = (typeof PURCHASE_REQUEST_STATUSES)[number];
