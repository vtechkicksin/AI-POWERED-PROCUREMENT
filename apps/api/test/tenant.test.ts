import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { pool } from '../src/db/pool.js';
import { users } from '../src/db/schema/index.js';
import { withTenant } from '../src/db/tenant.js';
import { createTestDb } from './helpers/db.js';

// Test data is created/removed with the OWNER connection (bypasses RLS);
// everything under test runs through withTenant as app_user (RLS applies).
const t = createTestDb('tenant');
let orgA: string;
let orgB: string;

beforeAll(async () => {
  await t.connect();
  orgA = await t.createOrg('org-a');
  orgB = await t.createOrg('org-b');
  await t.createUser({ orgId: orgA, localPart: 'a' });
  await t.createUser({ orgId: orgB, localPart: 'b' });
});

afterAll(async () => {
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('withTenant', () => {
  it('limits queries to the given organization (both directions)', async () => {
    const emailsFor = (orgId: string) =>
      withTenant({ orgId, isSuperAdmin: false }, async (tx) =>
        (await tx.select({ email: users.email }).from(users)).map((u) => u.email),
      );

    expect(await emailsFor(orgA)).toEqual(['a@tenant.test']);
    expect(await emailsFor(orgB)).toEqual(['b@tenant.test']);
  });

  it("cannot read another organization's row even by asking for it directly", async () => {
    const rows = await withTenant({ orgId: orgA, isSuperAdmin: false }, (tx) =>
      tx.select().from(users).where(eq(users.email, 'b@tenant.test')),
    );

    expect(rows).toEqual([]);
  });

  it('lets a super_admin see every organization', async () => {
    const emails = await withTenant({ orgId: null, isSuperAdmin: true }, async (tx) =>
      (await tx.select({ email: users.email }).from(users)).map((u) => u.email),
    );

    expect(emails).toEqual(expect.arrayContaining(['a@tenant.test', 'b@tenant.test']));
  });

  it('clears the scope when the call ends (setting is transaction-local)', async () => {
    await withTenant({ orgId: orgA, isSuperAdmin: false }, async () => undefined);

    const { rows } = await db.execute<{ org: string | null }>(
      sql`SELECT app_current_org_id() AS org`,
    );
    expect(rows[0]!.org).toBeNull();
    // ...and outside withTenant, RLS shows nothing at all (default deny).
    expect(await db.select().from(users)).toEqual([]);
  });

  it('rolls back everything if the callback throws', async () => {
    await expect(
      withTenant({ orgId: orgA, isSuperAdmin: false }, async (tx) => {
        await tx.insert(users).values({
          orgId: orgA,
          email: 'rollback@tenant.test',
          passwordHash: 'h',
          fullName: 'Rollback',
          role: 'employee',
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const { rows } = await t.owner.query(
      `SELECT 1 FROM users WHERE email = 'rollback@tenant.test'`,
    );
    expect(rows).toHaveLength(0);
  });

  it('rejects a malformed orgId before touching the database', async () => {
    const fn = vi.fn();

    await expect(withTenant({ orgId: "x' OR '1'='1", isSuperAdmin: false }, fn)).rejects.toThrow(
      /Invalid tenant context/,
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects a non-super_admin without an organization', async () => {
    const fn = vi.fn();

    await expect(withTenant({ orgId: null, isSuperAdmin: false }, fn)).rejects.toThrow(
      /orgId is required/,
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it('never includes the rejected value in the error message', async () => {
    const bad = 'not-a-uuid-SECRET';

    await expect(withTenant({ orgId: bad, isSuperAdmin: false }, vi.fn())).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(bad) }),
    );
  });
});
