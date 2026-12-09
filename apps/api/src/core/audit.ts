import type { Tx } from "../db/client.js";
import { auditLogs } from "../db/schema.js";
import type { TenantContext } from "../db/tenant.js";

/**
 * Append-only business audit trail. Metadata must contain identifiers and
 * decisions only — never document text or extracted confidential content.
 */
export async function audit(
  tx: Tx,
  ctx: TenantContext,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(auditLogs).values({
    organizationId: ctx.orgId,
    actorId: ctx.userId,
    action,
    entityType,
    entityId,
    metadata,
  });
}
