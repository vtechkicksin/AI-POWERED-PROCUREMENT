import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { userRoleEnum } from './enums.js';
import { organizations } from './organizations.js';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // NULL only for super_admin (platform operator, not part of any tenant) — see CHECK below.
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'restrict' }),
    email: text('email').notNull(),
    // bcrypt/argon2 hash, never the password itself. Never returned by the API.
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    role: userRoleEnum('role').notNull(),
    department: text('department'),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // Login is email + password with no org picker, so email must be unique platform-wide.
    // lower(): "A@x.com" and "a@x.com" are the same account.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`),
    index('users_org_id_idx').on(t.orgId),
    // Lets tenant tables reference (user_id, org_id) together, so a row can't name a user
    // from another organization (same pattern as suppliers_id_org_uq).
    unique('users_id_org_uq').on(t.id, t.orgId),
    // Enforced by the database, not just app code: only super_admin may have no organization,
    // and super_admin must NOT belong to one.
    check(
      'users_org_matches_role',
      sql`(${t.role} = 'super_admin' AND ${t.orgId} IS NULL) OR (${t.role} <> 'super_admin' AND ${t.orgId} IS NOT NULL)`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
