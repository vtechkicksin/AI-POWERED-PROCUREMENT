import { hasPermission, type Permission, type Role } from '@procurement/shared';
import { ConflictError, ForbiddenError, ValidationError } from '../../core/errors.js';
import type { PurchaseRequestStatus } from '../../db/schema/index.js';

/**
 * The purchase request lifecycle, as data. Pure: no database, no clock — so every
 * (status × action × actor) combination is unit-tested. transitions.service.ts applies
 * the decision to the database.
 *
 *   draft ──submit──► submitted ──start_review──► in_review ──approve──► approved ──mark_ordered──► ordered
 *     ▲  └─cancel─┐      └─cancel─┐                │  │
 *     │           ▼               ▼                │  └──reject──► rejected
 *     │        cancelled       cancelled           │
 *     └─────────── request_changes ◄───────────────┘
 *
 * approved / rejected / cancelled / ordered are final except approved -> ordered.
 */
export const PR_ACTIONS = [
  'submit',
  'cancel',
  'start_review',
  'request_changes',
  'approve',
  'reject',
  'mark_ordered',
] as const;
export type PrAction = (typeof PR_ACTIONS)[number];

/** A person, or the platform itself (a workflow step, purchase order generation). */
export type Actor = { kind: 'user'; userId: string; role: Role } | { kind: 'system' };

interface Rule {
  from: readonly PurchaseRequestStatus[];
  to: PurchaseRequestStatus;
  /** 'requester' = only the person who created it; otherwise a permission. */
  who: 'requester' | Permission;
  /** The platform may also do this, with no person behind it. */
  systemAllowed?: boolean;
  /** Separation of duties: nobody decides on their own request, whatever their role. */
  notByRequester?: boolean;
  commentRequired?: boolean;
  needsItems?: boolean;
  /** Timestamp column to set to "now". */
  stamps?: 'submittedAt' | 'decidedAt';
}

export const PR_TRANSITIONS: Record<PrAction, Rule> = {
  submit: {
    from: ['draft'],
    to: 'submitted',
    who: 'requester',
    needsItems: true,
    stamps: 'submittedAt',
  },
  cancel: { from: ['draft', 'submitted'], to: 'cancelled', who: 'requester' },
  start_review: { from: ['submitted'], to: 'in_review', who: 'pr.review', systemAllowed: true },
  request_changes: { from: ['in_review'], to: 'draft', who: 'pr.review', commentRequired: true },
  approve: {
    from: ['in_review'],
    to: 'approved',
    who: 'pr.approve',
    notByRequester: true,
    stamps: 'decidedAt',
  },
  reject: {
    from: ['in_review'],
    to: 'rejected',
    who: 'pr.approve',
    notByRequester: true,
    commentRequired: true,
    stamps: 'decidedAt',
  },
  // Done when a purchase order is generated (Task 13), by a manager or by the platform.
  mark_ordered: { from: ['approved'], to: 'ordered', who: 'po.generate', systemAllowed: true },
};

/** What the state machine needs to know about the request. */
export interface PrSnapshot {
  status: PurchaseRequestStatus;
  requesterId: string;
  itemCount: number;
}

export interface TransitionDecision {
  from: PurchaseRequestStatus;
  to: PurchaseRequestStatus;
  stamps?: 'submittedAt' | 'decidedAt';
}

const LABEL: Record<PrAction, string> = {
  submit: 'submit',
  cancel: 'cancel',
  start_review: 'start reviewing',
  request_changes: 'request changes to',
  approve: 'approve',
  reject: 'reject',
  mark_ordered: 'mark as ordered',
};

/**
 * Decides whether `actor` may apply `action` to the request, in this order:
 *   403 not allowed for you -> 409 not from this status -> 403 own request -> 400 missing input.
 * Who-may comes first so callers without the right never learn more about the request.
 */
export function decideTransition(
  pr: PrSnapshot,
  action: PrAction,
  actor: Actor,
  comment?: string,
): TransitionDecision {
  const rule = PR_TRANSITIONS[action];

  // 1. Is this actor allowed to do this kind of thing at all?
  if (actor.kind === 'system') {
    if (!rule.systemAllowed)
      throw new ForbiddenError(`The system cannot ${LABEL[action]} requests`);
  } else if (rule.who === 'requester') {
    if (actor.userId !== pr.requesterId) {
      throw new ForbiddenError(`Only the requester can ${LABEL[action]} this request`);
    }
  } else if (!hasPermission(actor.role, rule.who)) {
    throw new ForbiddenError();
  }

  // 2. Is it allowed from the current status?
  if (!rule.from.includes(pr.status)) {
    throw new ConflictError(`Cannot ${LABEL[action]} a request that is ${pr.status}`);
  }

  // 3. Separation of duties.
  if (rule.notByRequester && actor.kind === 'user' && actor.userId === pr.requesterId) {
    throw new ForbiddenError(`You cannot ${LABEL[action]} your own request`);
  }

  // 4. Required input.
  if (rule.commentRequired && !comment?.trim()) {
    throw new ValidationError('Invalid request', [
      { path: 'comment', message: `A comment is required to ${LABEL[action]} a request` },
    ]);
  }
  if (rule.needsItems && pr.itemCount === 0) {
    throw new ValidationError('Invalid request', [
      { path: 'items', message: 'Add at least one item before submitting' },
    ]);
  }

  return { from: pr.status, to: rule.to, ...(rule.stamps && { stamps: rule.stamps }) };
}
