import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from './helpers/db.js';

/**
 * Database-level constraint tests. They use the OWNER connection on purpose: these rules
 * (CHECK, unique index) must hold no matter which role writes or whether RLS applies.
 * Each test runs in a transaction that is rolled back, so nothing is left behind.
 */
const t = createTestDb('schema');

/** Runs `fn` inside BEGIN ... ROLLBACK. */
async function inRolledBackTx(fn: () => Promise<void>): Promise<void> {
  await t.owner.query('BEGIN');
  try {
    await fn();
  } finally {
    await t.owner.query('ROLLBACK');
  }
}

/** Raw insert (not t.createUser) so tests can pass invalid roles and exact emails. */
async function insertUser(email: string, role: string, orgId: string | null): Promise<void> {
  await t.owner.query(
    `INSERT INTO users (org_id, email, password_hash, full_name, role)
     VALUES ($1, $2, 'not-a-real-hash', 'Test User', $3)`,
    [orgId, email, role],
  );
}

beforeAll(() => t.connect());
afterAll(() => t.end());

describe('users: organization vs role (CHECK users_org_matches_role)', () => {
  it('allows a super_admin without an organization', async () => {
    await inRolledBackTx(async () => {
      await expect(insertUser('root@schema.test', 'super_admin', null)).resolves.toBeUndefined();
    });
  });

  it('rejects a super_admin that belongs to an organization', async () => {
    await inRolledBackTx(async () => {
      const orgId = await t.createOrg('org-a');
      await expect(insertUser('root@schema.test', 'super_admin', orgId)).rejects.toThrow(
        /users_org_matches_role/,
      );
    });
  });

  it.each(['org_admin', 'procurement_manager', 'employee', 'approver'])(
    'rejects a %s without an organization',
    async (role) => {
      await inRolledBackTx(async () => {
        await expect(insertUser(`${role}@schema.test`, role, null)).rejects.toThrow(
          /users_org_matches_role/,
        );
      });
    },
  );

  it('rejects an unknown role (enum)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await t.createOrg('org-a');
      await expect(insertUser('x@schema.test', 'hacker', orgId)).rejects.toThrow(/user_role/);
    });
  });
});

describe('users: email uniqueness', () => {
  it('treats emails case-insensitively (a@x.test == A@X.test)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await t.createOrg('org-a');
      await insertUser('a@schema.test', 'employee', orgId);
      await expect(insertUser('A@SCHEMA.test', 'employee', orgId)).rejects.toThrow(
        /users_email_lower_uq/,
      );
    });
  });

  it('is unique across organizations, not just within one', async () => {
    await inRolledBackTx(async () => {
      const orgA = await t.createOrg('org-a');
      const orgB = await t.createOrg('org-b');
      await insertUser('same@schema.test', 'employee', orgA);
      await expect(insertUser('same@schema.test', 'employee', orgB)).rejects.toThrow(
        /users_email_lower_uq/,
      );
    });
  });
});

describe('organizations', () => {
  it('rejects a duplicate slug', async () => {
    await inRolledBackTx(async () => {
      await t.createOrg('acme');
      await expect(t.createOrg('acme')).rejects.toThrow(/organizations_slug_unique/);
    });
  });

  it('cannot be deleted while users still belong to it (ON DELETE RESTRICT)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await t.createOrg('org-a');
      await t.createUser({ orgId, localPart: 'a' });
      await expect(
        t.owner.query('DELETE FROM organizations WHERE id = $1', [orgId]),
      ).rejects.toThrow(/users_org_id_organizations_id_fk/);
    });
  });
});
