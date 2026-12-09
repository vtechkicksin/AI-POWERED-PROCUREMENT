/**
 * Purchase-request lifecycle as an explicit state machine.
 *
 *   DRAFT ──submit──► SUBMITTED ──start_review──► UNDER_REVIEW ──approve──► APPROVED ──mark_ordered──► ORDERED
 *     ▲  ◄──withdraw──┘                              │  │
 *     └──────────────────────request_changes─────────┘  └──reject──► REJECTED
 *   DRAFT/SUBMITTED/APPROVED ──cancel──► CANCELLED
 *
 * Keeping it pure (no DB) makes every rule unit-testable and lets the UI ask
 * "which actions can I take?" from the same source of truth.
 */
import { hasPermission, type Permission, type PrStatus, type Role } from "@procureiq/shared";

export const PR_ACTIONS = [
  "submit",
  "withdraw",
  "start_review",
  "request_changes",
  "approve",
  "reject",
  "cancel",
  "mark_ordered",
] as const;
export type PrAction = (typeof PR_ACTIONS)[number];

interface Rule {
  from: PrStatus[];
  to: PrStatus;
  /** Either the requester may do it, or someone with the permission. */
  requester?: boolean;
  permission?: Permission;
  /** Separation of duties: the requester may NOT perform this action. */
  notRequester?: boolean;
  commentRequired?: boolean;
  systemOnly?: boolean;
}

const RULES: Record<PrAction, Rule> = {
  submit: { from: ["DRAFT"], to: "SUBMITTED", requester: true },
  withdraw: { from: ["SUBMITTED"], to: "DRAFT", requester: true },
  start_review: { from: ["SUBMITTED"], to: "UNDER_REVIEW", permission: "pr:review" },
  request_changes: { from: ["UNDER_REVIEW"], to: "DRAFT", permission: "pr:review", commentRequired: true },
  approve: { from: ["UNDER_REVIEW"], to: "APPROVED", permission: "pr:approve", notRequester: true },
  reject: { from: ["SUBMITTED", "UNDER_REVIEW"], to: "REJECTED", permission: "pr:approve", notRequester: true, commentRequired: true },
  cancel: { from: ["DRAFT", "SUBMITTED", "APPROVED"], to: "CANCELLED", requester: true, permission: "pr:review" },
  mark_ordered: { from: ["APPROVED"], to: "ORDERED", systemOnly: true },
};

export interface TransitionActor {
  userId: string | null;
  role: Role | "SYSTEM";
}

export type TransitionCheck = { ok: true; to: PrStatus } | { ok: false; reason: string };

export function checkTransition(
  action: PrAction,
  current: PrStatus,
  actor: TransitionActor,
  requesterId: string,
  comment?: string | null,
): TransitionCheck {
  const rule = RULES[action];
  if (!rule.from.includes(current)) {
    return { ok: false, reason: `Cannot ${action.replace("_", " ")} a purchase request in status ${current}` };
  }
  if (rule.systemOnly) {
    return actor.role === "SYSTEM" ? { ok: true, to: rule.to } : { ok: false, reason: "This transition is performed by the system" };
  }
  if (actor.role === "SYSTEM") return { ok: false, reason: "System cannot perform user actions" };

  const isRequester = actor.userId === requesterId;
  if (rule.notRequester && isRequester) {
    return { ok: false, reason: "Separation of duties: you cannot approve or reject your own request" };
  }
  const allowedAsRequester = rule.requester && isRequester;
  const allowedByPermission = rule.permission ? hasPermission(actor.role, rule.permission) : false;
  if (!allowedAsRequester && !allowedByPermission) {
    return { ok: false, reason: "You do not have permission to perform this action" };
  }
  if (rule.commentRequired && !comment?.trim()) {
    return { ok: false, reason: "A comment is required for this action" };
  }
  return { ok: true, to: rule.to };
}

/** Actions this actor may take right now (drives UI buttons). */
export function availableActions(current: PrStatus, actor: TransitionActor, requesterId: string): PrAction[] {
  return PR_ACTIONS.filter((a) => checkTransition(a, current, actor, requesterId, "x").ok);
}

/** Drafts are the only editable state. */
export const isEditable = (s: PrStatus) => s === "DRAFT";
