import { expect } from 'vitest';
import type { Role } from '@procurement/shared';
import pg from 'pg';

/**
 * Test-data helpers. They use the OWNER connection, which bypasses row-level security,
 * so tests can set up data for several organizations and then check what app_user sees.
 *
 * Every test file passes its own `prefix`; all slugs and emails it creates carry it
 * (slug "rls-org-a", email "alice@rls.test"), so files never collide and cleanup()
 * removes exactly this file's data.
 */
export function createTestDb(prefix: string) {
  const owner = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER_TEST });

  const email = (localPart: string) => `${localPart}@${prefix}.test`;

  async function createOrg(name: string): Promise<string> {
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [name, `${prefix}-${name}`],
    );
    return rows[0]!.id;
  }

  async function createUser(opts: {
    orgId: string | null;
    localPart: string;
    role?: Role;
    passwordHash?: string;
  }): Promise<string> {
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO users (org_id, email, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        opts.orgId,
        email(opts.localPart),
        opts.passwordHash ?? 'not-a-real-hash',
        opts.localPart,
        opts.role ?? 'employee',
      ],
    );
    return rows[0]!.id;
  }

  /** Deletes everything this prefix created (children first, because of foreign keys). */
  async function cleanup(): Promise<void> {
    const orgFilter = `SELECT id FROM organizations WHERE slug LIKE $1`;
    await owner.query(`DELETE FROM audit_log WHERE org_id IN (${orgFilter})`, [`${prefix}-%`]);
    // Platform-level entries (org_id NULL) written by this file's super_admin users.
    await owner.query(
      `DELETE FROM audit_log WHERE org_id IS NULL
         AND actor_user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
      [`%@${prefix}.test`],
    );
    // Purchase requests first (they point at users and suppliers); items/events cascade.
    await owner.query(`DELETE FROM purchase_requests WHERE org_id IN (${orgFilter})`, [
      `${prefix}-%`,
    ]);
    await owner.query(`DELETE FROM org_counters WHERE org_id IN (${orgFilter})`, [`${prefix}-%`]);
    // Supplier child rows (contacts, products, deliveries) go with ON DELETE CASCADE.
    await owner.query(`DELETE FROM suppliers WHERE org_id IN (${orgFilter})`, [`${prefix}-%`]);
    await owner.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${prefix}.test`]);
    await owner.query(`DELETE FROM organizations WHERE slug LIKE $1`, [`${prefix}-%`]);
  }

  return {
    owner,
    email,
    createOrg,
    createUser,
    cleanup,
    connect: () => owner.connect(),
    end: () => owner.end(),
  };
}

/**
 * Asserts that a database call fails with a Postgres error matching `pattern`.
 *
 * Drizzle wraps driver errors in its own "Failed query: ..." error and keeps the real
 * Postgres error (e.g. "new row violates row-level security policy") in `err.cause`,
 * so we check the cause first. Fails loudly if the call unexpectedly succeeds.
 */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  const err = await promise.then(
    () => {
      throw new Error(`expected the query to fail with ${pattern}, but it succeeded`);
    },
    (e: unknown) => e,
  );
  const e = err as { message?: string; cause?: { message?: string } };
  expect(e.cause?.message ?? e.message).toMatch(pattern);
}
