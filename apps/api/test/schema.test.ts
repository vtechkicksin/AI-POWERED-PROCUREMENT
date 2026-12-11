import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Database-level constraint tests. They use the OWNER connection on purpose: these rules
 * (CHECK, unique index) must hold no matter which role writes or whether RLS applies.
 * Each test runs in a transaction that is rolled back, so nothing is left behind.
 */
const client = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER_TEST });

/** Runs `fn` inside BEGIN ... ROLLBACK. */
async function inRolledBackTx(fn: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

async function createOrg(slug: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO organizations (name, slug) VALUES ($1, $1) RETURNING id`,
    [slug],
  );
  return rows[0]!.id;
}

async function insertUser(email: string, role: string, orgId: string | null): Promise<void> {
  await client.query(
    `INSERT INTO users (org_id, email, password_hash, full_name, role)
     VALUES ($1, $2, 'not-a-real-hash', 'Test User', $3)`,
    [orgId, email, role],
  );
}

beforeAll(async () => {
  await client.connect();
});

afterAll(async () => {
  await client.end();
});

describe('users: organization vs role (CHECK users_org_matches_role)', () => {
  it('allows a super_admin without an organization', async () => {
    await inRolledBackTx(async () => {
      await expect(insertUser('root@platform.test', 'super_admin', null)).resolves.toBeUndefined();
    });
  });

  it('rejects a super_admin that belongs to an organization', async () => {
    await inRolledBackTx(async () => {
      const orgId = await createOrg('org-a');
      await expect(insertUser('root@platform.test', 'super_admin', orgId)).rejects.toThrow(
        /users_org_matches_role/,
      );
    });
  });

  it.each(['org_admin', 'procurement_manager', 'employee', 'approver'])(
    'rejects a %s without an organization',
    async (role) => {
      await inRolledBackTx(async () => {
        await expect(insertUser(`${role}@x.test`, role, null)).rejects.toThrow(
          /users_org_matches_role/,
        );
      });
    },
  );

  it('rejects an unknown role (enum)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await createOrg('org-a');
      await expect(insertUser('x@x.test', 'hacker', orgId)).rejects.toThrow(/user_role/);
    });
  });
});

describe('users: email uniqueness', () => {
  it('treats emails case-insensitively (a@x.test == A@X.test)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await createOrg('org-a');
      await insertUser('a@x.test', 'employee', orgId);
      await expect(insertUser('A@X.test', 'employee', orgId)).rejects.toThrow(
        /users_email_lower_uq/,
      );
    });
  });

  it('is unique across organizations, not just within one', async () => {
    await inRolledBackTx(async () => {
      const orgA = await createOrg('org-a');
      const orgB = await createOrg('org-b');
      await insertUser('same@x.test', 'employee', orgA);
      await expect(insertUser('same@x.test', 'employee', orgB)).rejects.toThrow(
        /users_email_lower_uq/,
      );
    });
  });
});

describe('organizations', () => {
  it('rejects a duplicate slug', async () => {
    await inRolledBackTx(async () => {
      await createOrg('acme');
      await expect(createOrg('acme')).rejects.toThrow(/organizations_slug_unique/);
    });
  });

  it('cannot be deleted while users still belong to it (ON DELETE RESTRICT)', async () => {
    await inRolledBackTx(async () => {
      const orgId = await createOrg('org-a');
      await insertUser('a@x.test', 'employee', orgId);
      await expect(
        client.query('DELETE FROM organizations WHERE id = $1', [orgId]),
      ).rejects.toThrow(/users_org_id_organizations_id_fk/);
    });
  });
});
