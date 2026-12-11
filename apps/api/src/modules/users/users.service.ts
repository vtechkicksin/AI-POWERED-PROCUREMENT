import { and, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../auth/authenticate.js';
import { recordAudit } from '../../core/audit.js';
import { isUniqueViolation } from '../../core/db-errors.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../core/errors.js';
import { offsetOf, toPage, type Page } from '../../core/pagination.js';
import { organizations, users } from '../../db/schema/index.js';
import type { Tx } from '../../db/tenant.js';
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from './users.schemas.js';

/**
 * The ONLY columns ever returned for a user. Selecting explicitly (instead of `select()`)
 * means password_hash can't leak by accident, even if a new sensitive column is added.
 */
export const publicUserColumns = {
  id: users.id,
  orgId: users.orgId,
  email: users.email,
  fullName: users.fullName,
  role: users.role,
  department: users.department,
  isActive: users.isActive,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
};

/** Escapes LIKE wildcards so a search for "50%" matches literally. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listUsers(tx: Tx, query: ListUsersQuery) {
  // No org filter needed for tenant users: RLS already limits rows to their organization.
  const filters: (SQL | undefined)[] = [
    query.role ? eq(users.role, query.role) : undefined,
    query.isActive !== undefined ? eq(users.isActive, query.isActive) : undefined,
    query.orgId ? eq(users.orgId, query.orgId) : undefined,
    query.search
      ? or(
          ilike(users.fullName, `%${escapeLike(query.search)}%`),
          ilike(users.email, `%${escapeLike(query.search)}%`),
        )
      : undefined,
  ];
  const where = and(...filters);

  const items = await tx
    .select(publicUserColumns)
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt), users.id)
    .limit(query.pageSize)
    .offset(offsetOf(query));
  const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(users).where(where);

  return toPage(items, total, query);
}

/** Inserts a user row. `passwordHash` is computed by the caller OUTSIDE the transaction (slow). */
export async function insertUser(
  tx: Tx,
  actor: AuthContext,
  data: Omit<CreateUserInput, 'password'> & { orgId: string; passwordHash: string },
) {
  try {
    const [created] = await tx
      .insert(users)
      .values({
        orgId: data.orgId,
        email: data.email,
        fullName: data.fullName,
        role: data.role,
        department: data.department ?? null,
        passwordHash: data.passwordHash,
      })
      .returning(publicUserColumns);

    await recordAudit(tx, {
      orgId: data.orgId,
      actorUserId: actor.userId,
      action: 'user.created',
      entityType: 'user',
      entityId: created!.id,
      metadata: { role: data.role },
    });
    return created!;
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_lower_uq')) {
      throw new ConflictError('Email already in use');
    }
    throw err;
  }
}

export async function createUser(
  tx: Tx,
  actor: AuthContext,
  input: Omit<CreateUserInput, 'password'> & { passwordHash: string },
) {
  let orgId: string;
  if (actor.role === 'super_admin') {
    if (!input.orgId) throw new ValidationError('orgId is required');
    const [org] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, input.orgId));
    if (!org) throw new NotFoundError('Organization not found');
    orgId = org.id;
  } else {
    // Tenant admins always create users in their own organization.
    if (input.orgId && input.orgId !== actor.orgId) throw new ForbiddenError();
    orgId = actor.orgId!;
  }
  return insertUser(tx, actor, { ...input, orgId });
}

export async function updateUser(tx: Tx, actor: AuthContext, id: string, patch: UpdateUserInput) {
  // Lock-out protection: you can't demote or disable yourself.
  if (id === actor.userId && (patch.role !== undefined || patch.isActive === false)) {
    throw new ValidationError('You cannot change your own role or deactivate yourself');
  }

  // RLS: a user from another org is invisible here -> 404 (never "exists but not yours").
  const [target] = await tx
    .select({ role: users.role, orgId: users.orgId })
    .from(users)
    .where(eq(users.id, id));
  if (!target) throw new NotFoundError('User not found');
  if (target.role === 'super_admin') throw new ForbiddenError(); // platform accounts: not via API

  const [updated] = await tx
    .update(users)
    .set(patch)
    .where(eq(users.id, id))
    .returning(publicUserColumns);

  await recordAudit(tx, {
    orgId: target.orgId,
    actorUserId: actor.userId,
    action: 'user.updated',
    entityType: 'user',
    entityId: id,
    changedFields: Object.keys(patch).sort(),
  });
  return updated!;
}

export type PublicUser = Awaited<ReturnType<typeof updateUser>>;
export type UserPage = Page<PublicUser>;
