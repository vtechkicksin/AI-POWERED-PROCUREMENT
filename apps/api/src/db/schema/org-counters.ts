import { sql } from 'drizzle-orm';
import { check, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.js';

/**
 * Per-organization, per-year sequence numbers (PR-2026-0001, …). One row per
 * (org, counter, year); see core/counters.ts for the concurrency-safe increment.
 */
export const orgCounters = pgTable(
  'org_counters',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    year: integer('year').notNull(),
    value: integer('value').notNull(),
  },
  (t) => [
    primaryKey({ name: 'org_counters_pk', columns: [t.orgId, t.name, t.year] }),
    check('org_counters_value_positive', sql`${t.value} > 0`),
  ],
);
