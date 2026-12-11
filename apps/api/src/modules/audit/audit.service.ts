import { and, count, desc, eq, gte, lte, type SQL } from 'drizzle-orm';
import { offsetOf, toPage } from '../../core/pagination.js';
import { auditLog, users } from '../../db/schema/index.js';
import type { Tx } from '../../db/tenant.js';
import type { ListAuditLogQuery } from './audit.schemas.js';

/**
 * Lists audit entries, newest first. No org filter here: RLS limits an org_admin to their
 * own organization's entries; a super_admin sees all and may narrow with ?orgId=.
 */
export async function listAuditLog(tx: Tx, query: ListAuditLogQuery) {
  const filters: (SQL | undefined)[] = [
    query.action ? eq(auditLog.action, query.action) : undefined,
    query.entityType ? eq(auditLog.entityType, query.entityType) : undefined,
    query.entityId ? eq(auditLog.entityId, query.entityId) : undefined,
    query.actorUserId ? eq(auditLog.actorUserId, query.actorUserId) : undefined,
    query.orgId ? eq(auditLog.orgId, query.orgId) : undefined,
    query.from ? gte(auditLog.createdAt, new Date(query.from)) : undefined,
    query.to ? lte(auditLog.createdAt, new Date(query.to)) : undefined,
  ];
  const where = and(...filters);

  // LEFT JOIN (not a raw subquery — see 3.4) so entries survive a deleted actor.
  // The join also runs under RLS: an org_admin can't see platform operators (super_admins),
  // so for entries they made `actor` is null while `actorUserId` is still returned.
  const rows = await tx
    .select({
      id: auditLog.id,
      orgId: auditLog.orgId,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      metadata: auditLog.metadata,
      createdAt: auditLog.createdAt,
      actorUserId: auditLog.actorUserId,
      actorFullName: users.fullName,
      actorEmail: users.email,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(query.pageSize)
    .offset(offsetOf(query));

  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(auditLog)
    .where(where);

  const items = rows.map(({ actorFullName, actorEmail, ...entry }) => ({
    ...entry,
    actor:
      entry.actorUserId && actorEmail !== null
        ? { id: entry.actorUserId, fullName: actorFullName, email: actorEmail }
        : null,
  }));
  return toPage(items, total, query);
}
