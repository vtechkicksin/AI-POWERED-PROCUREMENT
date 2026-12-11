import type { Role } from '@procurement/shared';
import { eq, sql } from 'drizzle-orm';
import { getDummyHash, verifyPassword } from '../../auth/password.js';
import { UnauthorizedError } from '../../core/errors.js';
import { db } from '../../db/client.js';
import { auditLog, organizations, users } from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  orgId: string | null;
}

/** Row returned by the auth_lookup_user() SQL function (migration 0002). */
interface LookupRow extends Record<string, unknown> {
  id: string;
  org_id: string | null;
  role: Role;
  password_hash: string;
  is_active: boolean;
}

// One message for every failure, so callers can't tell which emails exist,
// or whether an account / organization is disabled.
const invalidCredentials = () => new UnauthorizedError('Invalid email or password');

export async function authenticate(email: string, password: string): Promise<AuthenticatedUser> {
  // 1. The one narrow RLS bypass: find this single user by email (we don't know the org yet).
  const { rows } = await db.execute<LookupRow>(sql`SELECT * FROM auth_lookup_user(${email})`);
  const found = rows[0];

  // 2. Always run the (slow) password check — against a dummy hash if the email is unknown —
  //    so both cases take the same time.
  const passwordOk = await verifyPassword(password, found?.password_hash ?? (await getDummyHash()));
  if (!found || !passwordOk || !found.is_active) throw invalidCredentials();

  // 3. From here on we know the org, so everything runs under normal RLS.
  const ctx = { orgId: found.org_id, isSuperAdmin: found.role === 'super_admin' };
  return withTenant(ctx, async (tx) => {
    if (found.org_id) {
      const [org] = await tx
        .select({ isActive: organizations.isActive })
        .from(organizations)
        .where(eq(organizations.id, found.org_id));
      if (!org?.isActive) throw invalidCredentials(); // also rolls back this transaction
    }

    const [user] = await tx
      .update(users)
      .set({ lastLoginAt: new Date() })
      .where(eq(users.id, found.id))
      .returning({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        orgId: users.orgId,
      });

    await tx.insert(auditLog).values({
      orgId: found.org_id,
      actorUserId: found.id,
      action: 'auth.login',
      entityType: 'user',
      entityId: found.id,
    });

    return user!;
  });
}
