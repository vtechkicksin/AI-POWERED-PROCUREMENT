import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { pool } from '../src/db/pool.js';
import { auditLog, organizations, users } from '../src/db/schema/index.js';
import { withTenant, type TenantContext } from '../src/db/tenant.js';
import { createTestDb, expectDbError } from './helpers/db.js';

/**
 * Row-level security isolation tests.
 *
 * Setup data is written with the OWNER connection (bypasses RLS). Every action under test
 * runs as app_user through withTenant, exactly like the API will. Cross-org attempts must
 * be hidden (0 rows), rejected (RLS error), or refused (permission denied).
 */
const t = createTestDb('rls');

let orgA: string;
let orgB: string;

const asOrg = (orgId: string): TenantContext => ({ orgId, isSuperAdmin: false });
const asSuperAdmin: TenantContext = { orgId: null, isSuperAdmin: true };

beforeAll(async () => {
  await t.connect();
  orgA = await t.createOrg('org-a');
  orgB = await t.createOrg('org-b');
  await t.createUser({ orgId: orgA, localPart: 'alice' });
  await t.createUser({ orgId: orgB, localPart: 'bob' });
  await t.owner.query(
    `INSERT INTO audit_log (org_id, action, entity_type) VALUES ($1, 'seed.a', 'test'), ($2, 'seed.b', 'test')`,
    [orgA, orgB],
  );
});

afterAll(async () => {
  await t.cleanup();
  await t.end();
  await pool.end();
});

// -----------------------------------------------------------------------------
// users — run every check in BOTH directions (A attacks B, and B attacks A)
// -----------------------------------------------------------------------------
describe.each([
  { me: 'org A', victim: 'org B', myUser: 'alice', victimUser: 'bob' },
  { me: 'org B', victim: 'org A', myUser: 'bob', victimUser: 'alice' },
])('users: $me vs $victim', ({ myUser, victimUser }) => {
  // Resolved lazily: org IDs only exist after beforeAll has run.
  const ids = () =>
    myUser === 'alice' ? { mine: orgA, theirs: orgB } : { mine: orgB, theirs: orgA };

  it('sees only its own users', async () => {
    const emails = await withTenant(asOrg(ids().mine), async (tx) =>
      (await tx.select({ email: users.email }).from(users)).map((u) => u.email),
    );
    expect(emails).toEqual([t.email(myUser)]);
  });

  it("cannot read the other org's user, even by exact email", async () => {
    const rows = await withTenant(asOrg(ids().mine), (tx) =>
      tx
        .select()
        .from(users)
        .where(eq(users.email, t.email(victimUser))),
    );
    expect(rows).toEqual([]);
  });

  it('cannot insert a user into the other org', async () => {
    await expectDbError(
      withTenant(asOrg(ids().mine), (tx) =>
        tx.insert(users).values({
          orgId: ids().theirs,
          email: t.email(`intruder-${myUser}`),
          passwordHash: 'h',
          fullName: 'Intruder',
          role: 'employee',
        }),
      ),
      /row-level security/,
    );
  });

  it("cannot update the other org's user (0 rows affected)", async () => {
    const updated = await withTenant(asOrg(ids().mine), (tx) =>
      tx
        .update(users)
        .set({ fullName: 'hacked' })
        .where(eq(users.email, t.email(victimUser)))
        .returning(),
    );
    expect(updated).toEqual([]);

    const { rows } = await t.owner.query(`SELECT full_name FROM users WHERE email = $1`, [
      t.email(victimUser),
    ]);
    expect(rows[0].full_name).toBe(victimUser); // unchanged
  });

  it("cannot delete the other org's user (0 rows affected)", async () => {
    const deleted = await withTenant(asOrg(ids().mine), (tx) =>
      tx
        .delete(users)
        .where(eq(users.email, t.email(victimUser)))
        .returning(),
    );
    expect(deleted).toEqual([]);

    const { rows } = await t.owner.query(`SELECT 1 FROM users WHERE email = $1`, [
      t.email(victimUser),
    ]);
    expect(rows).toHaveLength(1); // still there
  });

  it('cannot move its own user into the other org', async () => {
    await expectDbError(
      withTenant(asOrg(ids().mine), (tx) =>
        tx
          .update(users)
          .set({ orgId: ids().theirs })
          .where(eq(users.email, t.email(myUser))),
      ),
      /row-level security/,
    );
  });
});

// -----------------------------------------------------------------------------
// organizations
// -----------------------------------------------------------------------------
describe('organizations', () => {
  it('a member sees only its own organization', async () => {
    const ids = await withTenant(asOrg(orgA), async (tx) =>
      (await tx.select({ id: organizations.id }).from(organizations)).map((o) => o.id),
    );
    expect(ids).toEqual([orgA]);
  });

  it('a member cannot create an organization', async () => {
    await expectDbError(
      withTenant(asOrg(orgA), (tx) =>
        tx.insert(organizations).values({ name: 'Rogue', slug: 'rls-rogue' }),
      ),
      /row-level security/,
    );
  });

  it('a member cannot rename another organization (0 rows affected)', async () => {
    const updated = await withTenant(asOrg(orgA), (tx) =>
      tx
        .update(organizations)
        .set({ name: 'hacked' })
        .where(eq(organizations.id, orgB))
        .returning(),
    );
    expect(updated).toEqual([]);
  });

  it('a member can update its own organization (which roles may is the API’s job)', async () => {
    const updated = await withTenant(asOrg(orgA), (tx) =>
      tx
        .update(organizations)
        .set({ name: 'org-a' })
        .where(eq(organizations.id, orgA))
        .returning({ id: organizations.id }),
    );
    expect(updated).toEqual([{ id: orgA }]);
  });

  it('a member cannot delete even its own organization', async () => {
    const deleted = await withTenant(asOrg(orgA), (tx) =>
      tx.delete(organizations).where(eq(organizations.id, orgA)).returning(),
    );
    expect(deleted).toEqual([]);
  });

  it('a super_admin can create an organization', async () => {
    const created = await withTenant(asSuperAdmin, (tx) =>
      tx
        .insert(organizations)
        .values({ name: 'New Org', slug: 'rls-new-org' })
        .returning({ slug: organizations.slug }),
    );
    expect(created).toEqual([{ slug: 'rls-new-org' }]);
  });
});

// -----------------------------------------------------------------------------
// audit_log — tenant-scoped and append-only
// -----------------------------------------------------------------------------
describe('audit_log', () => {
  it("a member reads only its own organization's entries", async () => {
    const actions = await withTenant(asOrg(orgA), async (tx) =>
      (await tx.select({ action: auditLog.action }).from(auditLog)).map((a) => a.action),
    );
    expect(actions).toEqual(['seed.a']);
  });

  it('a member can append an entry for its own organization', async () => {
    const inserted = await withTenant(asOrg(orgA), (tx) =>
      tx
        .insert(auditLog)
        .values({ orgId: orgA, action: 'test.ok', entityType: 'test' })
        .returning({ action: auditLog.action }),
    );
    expect(inserted).toEqual([{ action: 'test.ok' }]);
  });

  it('a member cannot write an entry into another organization', async () => {
    await expectDbError(
      withTenant(asOrg(orgA), (tx) =>
        tx.insert(auditLog).values({ orgId: orgB, action: 'forged', entityType: 'test' }),
      ),
      /row-level security/,
    );
  });

  it('a member cannot write a platform-level entry (org_id NULL)', async () => {
    await expectDbError(
      withTenant(asOrg(orgA), (tx) =>
        tx.insert(auditLog).values({ orgId: null, action: 'forged', entityType: 'test' }),
      ),
      /row-level security/,
    );
  });

  // History can't be rewritten by anyone using the app role — not even a super_admin.
  describe.each([
    { who: 'org member', ctx: () => asOrg(orgA) },
    { who: 'super_admin', ctx: () => asSuperAdmin },
  ])('as $who', ({ ctx }) => {
    it.each([
      ['UPDATE', sql`UPDATE audit_log SET action = 'rewritten'`],
      ['DELETE', sql`DELETE FROM audit_log`],
      ['TRUNCATE', sql`TRUNCATE audit_log`],
    ])('%s is refused', async (_name, statement) => {
      await expectDbError(
        withTenant(ctx(), (tx) => tx.execute(statement)),
        /permission denied/,
      );
    });
  });
});

// -----------------------------------------------------------------------------
// auth_lookup_user — the single deliberate RLS bypass (login)
// -----------------------------------------------------------------------------
describe('auth_lookup_user', () => {
  it('finds a user with no tenant context, ignoring email case', async () => {
    const { rows } = await db.execute(
      sql`SELECT * FROM auth_lookup_user(${t.email('ALICE').toUpperCase()})`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ org_id: orgA, role: 'employee', is_active: true });
  });

  it('returns only the five columns login needs', async () => {
    const { rows } = await db.execute(sql`SELECT * FROM auth_lookup_user(${t.email('alice')})`);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ['id', 'is_active', 'org_id', 'password_hash', 'role'].sort(),
    );
  });

  it('returns nothing for an unknown email', async () => {
    const { rows } = await db.execute(sql`SELECT * FROM auth_lookup_user('nobody@rls.test')`);
    expect(rows).toEqual([]);
  });

  it('does not open up the users table itself', async () => {
    // Outside withTenant (no org set) a plain SELECT still sees nothing.
    expect(await db.select().from(users)).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// app_user cannot switch the protection off
// -----------------------------------------------------------------------------
describe('app_user cannot bypass RLS', () => {
  it('cannot disable RLS on a table', async () => {
    await expectDbError(
      db.execute(sql`ALTER TABLE users DISABLE ROW LEVEL SECURITY`),
      /must be owner/,
    );
  });

  it('cannot turn row_security off to read past the policies', async () => {
    await expectDbError(
      withTenant(asOrg(orgA), async (tx) => {
        await tx.execute(sql`SET LOCAL row_security = off`);
        return tx.select().from(users);
      }),
      /row-level security/,
    );
  });

  it('cannot switch to the owner role', async () => {
    await expectDbError(db.execute(sql`SET ROLE procurement`), /permission denied/);
  });
});

// -----------------------------------------------------------------------------
// Safety net for FUTURE tables
// -----------------------------------------------------------------------------
describe('every tenant table is protected', () => {
  it('every table with an org_id column has row-level security enabled', async () => {
    // Asks Postgres's own catalog, so it automatically covers tables added later
    // (suppliers, purchase requests, document chunks...). Forgetting
    // app_enable_tenant_rls('new_table') in a migration makes this test fail.
    const { rows } = await t.owner.query<{ table: string; rls: boolean }>(`
      SELECT c.relname AS table, c.relrowsecurity AS rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname
    `);

    // Sanity check: the query really finds the tenant tables we know about.
    expect(rows.map((r) => r.table)).toEqual(expect.arrayContaining(['audit_log', 'users']));
    expect(rows.filter((r) => !r.rls).map((r) => r.table)).toEqual([]);
  });

  it('organizations (keyed by id, not org_id) has row-level security enabled', async () => {
    const { rows } = await t.owner.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid = 'public.organizations'::regclass`,
    );
    expect(rows[0].relrowsecurity).toBe(true);
  });
});
