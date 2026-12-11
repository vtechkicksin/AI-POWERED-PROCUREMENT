import { count, desc, eq } from 'drizzle-orm';
import type { AuthContext } from '../../auth/authenticate.js';
import { recordAudit } from '../../core/audit.js';
import { isUniqueViolation } from '../../core/db-errors.js';
import { ConflictError, NotFoundError } from '../../core/errors.js';
import { offsetOf, toPage, type PaginationQuery } from '../../core/pagination.js';
import { organizations, users } from '../../db/schema/index.js';
import type { Tx } from '../../db/tenant.js';
import { insertUser } from '../users/users.service.js';
import type { CreateOrganizationInput, UpdateOrganizationInput } from './organizations.schemas.js';

const orgColumns = {
  id: organizations.id,
  name: organizations.name,
  slug: organizations.slug,
  isActive: organizations.isActive,
  createdAt: organizations.createdAt,
};

/**
 * Creates an organization AND its first org_admin in one transaction (caller's withTenant):
 * an organization can never exist without someone able to manage it.
 */
export async function createOrganization(
  tx: Tx,
  actor: AuthContext,
  input: Omit<CreateOrganizationInput, 'admin'> & {
    admin: Omit<CreateOrganizationInput['admin'], 'password'> & { passwordHash: string };
  },
) {
  let org;
  try {
    [org] = await tx
      .insert(organizations)
      .values({ name: input.name, slug: input.slug })
      .returning(orgColumns);
  } catch (err) {
    if (isUniqueViolation(err, 'organizations_slug_unique')) {
      throw new ConflictError('Slug already in use');
    }
    throw err;
  }

  await recordAudit(tx, {
    orgId: org!.id, // stored on the new org, so its own admins can see how it was created
    actorUserId: actor.userId,
    action: 'organization.created',
    entityType: 'organization',
    entityId: org!.id,
  });

  // If this fails (e.g. email taken), the whole transaction — organization included — rolls back.
  const admin = await insertUser(tx, actor, {
    orgId: org!.id,
    email: input.admin.email,
    fullName: input.admin.fullName,
    role: 'org_admin',
    passwordHash: input.admin.passwordHash,
  });

  return { organization: org!, admin };
}

export async function listOrganizations(tx: Tx, query: PaginationQuery) {
  // LEFT JOIN + GROUP BY (not a correlated subquery): with two tables in the query Drizzle
  // qualifies every column ("organizations"."id"). In a raw sql`` subquery it rendered
  // bare "id", which silently resolved to users.id and counted 0.
  const items = await tx
    .select({ ...orgColumns, userCount: count(users.id) })
    .from(organizations)
    .leftJoin(users, eq(users.orgId, organizations.id))
    .groupBy(organizations.id)
    .orderBy(desc(organizations.createdAt), organizations.id)
    .limit(query.pageSize)
    .offset(offsetOf(query));
  const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(organizations);
  return toPage(items, total, query);
}

export async function updateOrganization(
  tx: Tx,
  actor: AuthContext,
  id: string,
  patch: UpdateOrganizationInput,
) {
  const [updated] = await tx
    .update(organizations)
    .set(patch)
    .where(eq(organizations.id, id))
    .returning(orgColumns);
  if (!updated) throw new NotFoundError('Organization not found');

  await recordAudit(tx, {
    orgId: id,
    actorUserId: actor.userId,
    action: 'organization.updated',
    entityType: 'organization',
    entityId: id,
    changedFields: Object.keys(patch).sort(),
  });
  return updated;
}
