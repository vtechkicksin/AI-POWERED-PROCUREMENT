import { and, count, eq, sql } from 'drizzle-orm';
import { recordAudit } from '../../core/audit.js';
import { ConflictError, NotFoundError } from '../../core/errors.js';
import {
  purchaseRequestEvents,
  purchaseRequestItems,
  purchaseRequests,
} from '../../db/schema/index.js';
import type { Tx } from '../../db/tenant.js';
import { decideTransition, type Actor, type PrAction } from './state-machine.js';

/**
 * Applies a status change: decide (pure) -> update -> event row -> audit entry,
 * all in the caller's transaction, so they commit or roll back together.
 */
export async function applyTransition(
  tx: Tx,
  prId: string,
  action: PrAction,
  actor: Actor,
  comment?: string,
) {
  const [pr] = await tx
    .select({
      orgId: purchaseRequests.orgId,
      status: purchaseRequests.status,
      requesterId: purchaseRequests.requesterId,
    })
    .from(purchaseRequests)
    .where(eq(purchaseRequests.id, prId));
  if (!pr) throw new NotFoundError('Purchase request not found'); // includes other orgs (RLS)

  const [{ itemCount } = { itemCount: 0 }] = await tx
    .select({ itemCount: count() })
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.purchaseRequestId, prId));

  const decision = decideTransition({ ...pr, itemCount }, action, actor, comment);

  // "AND status = <from>": if someone else changed the request since we read it (two
  // approvers clicking at once), this matches no row and we stop with a 409 instead of
  // applying a decision made on stale data. Postgres re-checks the condition after
  // waiting for the other transaction's row lock, so exactly one of them wins.
  const [updated] = await tx
    .update(purchaseRequests)
    .set({
      status: decision.to,
      ...(decision.stamps && { [decision.stamps]: sql`now()` }),
    })
    .where(and(eq(purchaseRequests.id, prId), eq(purchaseRequests.status, decision.from)))
    .returning({ id: purchaseRequests.id, status: purchaseRequests.status });
  if (!updated) {
    throw new ConflictError('This request was changed by someone else just now; reload and retry');
  }

  const actorUserId = actor.kind === 'user' ? actor.userId : null;
  const trimmed = comment?.trim() || null;
  await tx.insert(purchaseRequestEvents).values({
    orgId: pr.orgId,
    purchaseRequestId: prId,
    fromStatus: decision.from,
    toStatus: decision.to,
    actorUserId,
    comment: trimmed,
  });
  await recordAudit(tx, {
    orgId: pr.orgId,
    actorUserId,
    action: `purchase_request.${action}`,
    entityType: 'purchase_request',
    entityId: prId,
    // The comment itself stays in the event row, not in the audit log.
    metadata: { from: decision.from, to: decision.to, byActor: actor.kind },
  });

  return updated;
}
