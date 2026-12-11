import { boolean, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** A tenant. Every business row in the platform belongs to exactly one organization. */
export const organizations = pgTable('organizations', {
  // Random UUIDs (not 1, 2, 3...) so IDs can't be guessed or used to count other tenants' data.
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  // URL-friendly unique identifier, e.g. "acme-manufacturing".
  slug: text('slug').notNull().unique(),
  // Per-organization configuration (recommendation weights, policy thresholds...), added later.
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
