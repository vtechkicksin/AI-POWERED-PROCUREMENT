import { auditLog } from '../db/schema/index.js';
import type { Tx } from '../db/tenant.js';

export interface AuditEntry {
  orgId: string | null;
  actorUserId: string | null;
  action: string; // "<entity>.<verb>", e.g. "user.updated"
  entityType: string;
  entityId?: string | null;
  /** NAMES of changed fields only — never their values (could be personal data). */
  changedFields?: string[];
  /** Small, non-sensitive facts (IDs, enum values). Primitives only, on purpose. */
  metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Writes an audit entry inside the SAME transaction as the change it describes:
 * if the change rolls back, so does its audit entry — and the change can't commit
 * without its entry. RLS (migration 0002) only lets it write into the caller's org.
 */
export async function recordAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    orgId: entry.orgId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    metadata: {
      ...(entry.changedFields && { changedFields: entry.changedFields }),
      ...entry.metadata,
    },
  });
}
