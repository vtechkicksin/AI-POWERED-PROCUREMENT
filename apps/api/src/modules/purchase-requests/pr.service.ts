import { and, asc, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { PR_STATUSES, PRIORITIES } from "@procureiq/shared";
import type { Tx } from "../../db/client.js";
import { sequential } from "../../db/sequential.js";
import {
  approvals,
  documents,
  organizations,
  purchaseRequestItems,
  purchaseRequests,
  quotations,
  suppliers,
  users,
} from "../../db/schema.js";
import type { TenantContext } from "../../db/tenant.js";
import { badRequest, forbidden, notFound } from "../../core/errors.js";
import { offsetOf, PageQuery } from "../../core/pagination.js";
import { audit } from "../../core/audit.js";
import { nextNumber } from "../../core/numbering.js";
import { availableActions, checkTransition, isEditable, PR_ACTIONS } from "../../domain/pr-state-machine.js";
import { resolveSettings } from "../../domain/org-settings.js";
import { compareMoney, computeLine, sumMoney } from "../../domain/pricing.js";

const Decimal2 = z.string().regex(/^\d+(\.\d{1,2})?$/, "Decimal with up to 2 places");
const Decimal3 = z.string().regex(/^\d+(\.\d{1,3})?$/, "Decimal with up to 3 places");

export const PrItemInput = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000).nullish(),
  quantity: Decimal3.refine((v) => Number(v) > 0, "Quantity must be > 0"),
  unit: z.string().max(20).default("unit"),
  estimatedUnitPrice: Decimal2.nullish(),
});

export const PrInput = z.object({
  title: z.string().min(3).max(200),
  department: z.string().min(1).max(80),
  priority: z.enum(PRIORITIES).default("MEDIUM"),
  estimatedBudget: Decimal2,
  currency: z.string().length(3).default("USD"),
  neededBy: z.string().date().nullish(),
  justification: z.string().max(4000).nullish(),
  category: z.string().max(60).nullish(),
  items: z.array(PrItemInput).min(1).max(100),
  submit: z.boolean().default(false),
});
export const PrPatch = PrInput.omit({ submit: true }).partial();

export const PrFilter = PageQuery.extend({
  status: z.enum(PR_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  department: z.string().max(80).optional(),
  search: z.string().max(100).optional(),
  mine: z.coerce.boolean().optional(),
});

export const TransitionInput = z.object({
  action: z.enum(PR_ACTIONS),
  comment: z.string().max(2000).nullish(),
});

/** Employees only ever see their own requests; everyone else sees the tenant's. */
function visibilityFilter(ctx: TenantContext): SQL | undefined {
  if (ctx.role === "EMPLOYEE") return eq(purchaseRequests.requesterId, ctx.userId!);
  return undefined;
}

export async function listPurchaseRequests(tx: Tx, ctx: TenantContext, f: z.infer<typeof PrFilter>) {
  const where: (SQL | undefined)[] = [visibilityFilter(ctx)];
  if (ctx.orgId) where.push(eq(purchaseRequests.organizationId, ctx.orgId));
  if (f.status) where.push(eq(purchaseRequests.status, f.status));
  if (f.priority) where.push(eq(purchaseRequests.priority, f.priority));
  if (f.department) where.push(eq(purchaseRequests.department, f.department));
  if (f.mine) where.push(eq(purchaseRequests.requesterId, ctx.userId!));
  if (f.search) {
    const t = `%${f.search.replace(/[%_]/g, "\\$&")}%`;
    where.push(or(ilike(purchaseRequests.title, t), ilike(purchaseRequests.number, t)));
  }
  const cond = and(...where);
  const [items, [{ total } = { total: 0 }]] = await sequential([
    tx
      .select({
        id: purchaseRequests.id,
        number: purchaseRequests.number,
        title: purchaseRequests.title,
        department: purchaseRequests.department,
        priority: purchaseRequests.priority,
        status: purchaseRequests.status,
        estimatedBudget: purchaseRequests.estimatedBudget,
        currency: purchaseRequests.currency,
        neededBy: purchaseRequests.neededBy,
        createdAt: purchaseRequests.createdAt,
        requesterName: users.name,
      })
      .from(purchaseRequests)
      .innerJoin(users, eq(users.id, purchaseRequests.requesterId))
      .where(cond)
      .orderBy(desc(purchaseRequests.createdAt))
      .limit(f.pageSize)
      .offset(offsetOf(f)),
    tx.select({ total: count() }).from(purchaseRequests).where(cond),
  ]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}

export async function loadPr(tx: Tx, ctx: TenantContext, id: string) {
  const [pr] = await tx
    .select()
    .from(purchaseRequests)
    .where(and(eq(purchaseRequests.id, id), ctx.orgId ? eq(purchaseRequests.organizationId, ctx.orgId) : undefined));
  if (!pr) throw notFound("Purchase request");
  if (ctx.role === "EMPLOYEE" && pr.requesterId !== ctx.userId) throw notFound("Purchase request");
  return pr;
}

export async function getPurchaseRequest(tx: Tx, ctx: TenantContext, id: string) {
  const pr = await loadPr(tx, ctx, id);
  const canSeeSourcing = ctx.role !== "EMPLOYEE";
  const [items, requester, quotes, docs, history] = await sequential([
    tx.select().from(purchaseRequestItems).where(eq(purchaseRequestItems.purchaseRequestId, id)).orderBy(asc(purchaseRequestItems.name)),
    tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, pr.requesterId)),
    canSeeSourcing
      ? tx
          .select({
            id: quotations.id,
            supplierId: quotations.supplierId,
            supplierName: suppliers.name,
            status: quotations.status,
            grandTotal: quotations.grandTotal,
            currency: quotations.currency,
            deliveryDays: quotations.deliveryDays,
            paymentTermsDays: quotations.paymentTermsDays,
            confidence: quotations.confidence,
            validationIssues: quotations.validationIssues,
            documentId: quotations.documentId,
          })
          .from(quotations)
          .innerJoin(suppliers, eq(suppliers.id, quotations.supplierId))
          .where(eq(quotations.purchaseRequestId, id))
      : Promise.resolve([]),
    tx
      .select({ id: documents.id, title: documents.title, kind: documents.kind, filename: documents.filename, status: documents.status, injectionFindings: documents.injectionFindings, createdAt: documents.createdAt })
      .from(documents)
      .where(eq(documents.purchaseRequestId, id)),
    tx
      .select({ id: approvals.id, entityType: approvals.entityType, status: approvals.status, comment: approvals.comment, decidedAt: approvals.decidedAt, decidedByName: users.name, createdAt: approvals.createdAt })
      .from(approvals)
      .leftJoin(users, eq(users.id, approvals.decidedBy))
      .where(and(eq(approvals.entityType, "PURCHASE_REQUEST"), eq(approvals.entityId, id)))
      .orderBy(asc(approvals.createdAt)),
  ]);
  return {
    ...pr,
    items,
    requester: requester[0] ?? null,
    quotations: quotes,
    documents: docs,
    approvalHistory: history,
    itemsEstimatedTotal: sumMoney(
      items.map((i) => (i.estimatedUnitPrice ? computeLine({ quantity: i.quantity, unitPrice: i.estimatedUnitPrice }).total : "0")),
    ),
    availableActions: availableActions(pr.status, { userId: ctx.userId, role: ctx.role }, pr.requesterId),
  };
}

export async function createPurchaseRequest(tx: Tx, ctx: TenantContext, orgId: string, input: z.infer<typeof PrInput>) {
  const [requester] = await tx.select({ department: users.department }).from(users).where(eq(users.id, ctx.userId!));
  const number = await nextNumber(tx, orgId, "PR", "purchase_requests");
  const { items, submit, ...fields } = input;
  const [pr] = await tx
    .insert(purchaseRequests)
    .values({
      ...fields,
      department: fields.department || requester?.department || "General",
      organizationId: orgId,
      number,
      requesterId: ctx.userId!,
      status: submit ? "SUBMITTED" : "DRAFT",
      submittedAt: submit ? new Date() : null,
    })
    .returning();
  await tx.insert(purchaseRequestItems).values(items.map((i) => ({ ...i, organizationId: orgId, purchaseRequestId: pr!.id })));
  await audit(tx, ctx, submit ? "pr.create_and_submit" : "pr.create", "purchase_request", pr!.id, { number });
  return pr!;
}

export async function updateDraft(tx: Tx, ctx: TenantContext, id: string, patch: z.infer<typeof PrPatch>) {
  const pr = await loadPr(tx, ctx, id);
  if (pr.requesterId !== ctx.userId) throw forbidden("Only the requester can edit this request");
  if (!isEditable(pr.status)) throw badRequest(`Only drafts can be edited (status is ${pr.status})`);
  const { items, ...fields } = patch;
  if (Object.keys(fields).length) await tx.update(purchaseRequests).set(fields).where(eq(purchaseRequests.id, id));
  if (items) {
    await tx.delete(purchaseRequestItems).where(eq(purchaseRequestItems.purchaseRequestId, id));
    await tx.insert(purchaseRequestItems).values(items.map((i) => ({ ...i, organizationId: pr.organizationId, purchaseRequestId: id })));
  }
  await audit(tx, ctx, "pr.update", "purchase_request", id, { fields: Object.keys(patch) });
}

export async function transitionPurchaseRequest(tx: Tx, ctx: TenantContext, id: string, input: z.infer<typeof TransitionInput>) {
  const pr = await loadPr(tx, ctx, id);
  const check = checkTransition(input.action, pr.status, { userId: ctx.userId, role: ctx.role }, pr.requesterId, input.comment);
  if (!check.ok) throw forbidden(check.reason);

  // High-value requests need a dedicated APPROVER; an ORG_ADMIN alone is not enough.
  if (input.action === "approve") {
    const [org] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, pr.organizationId));
    const threshold = resolveSettings(org?.settings).approvalThreshold;
    if (compareMoney(pr.estimatedBudget, threshold) > 0 && ctx.role !== "APPROVER") {
      throw forbidden(`Requests above ${threshold} ${pr.currency} must be approved by an APPROVER`);
    }
  }

  const now = new Date();
  const decision = ["approve", "reject", "request_changes"].includes(input.action);
  await tx
    .update(purchaseRequests)
    .set({
      status: check.to,
      ...(input.action === "submit" ? { submittedAt: now } : {}),
      ...(decision ? { decidedAt: now, decidedBy: ctx.userId, decisionComment: input.comment ?? null } : {}),
    })
    .where(eq(purchaseRequests.id, id));

  if (decision) {
    await tx.insert(approvals).values({
      organizationId: pr.organizationId,
      entityType: "PURCHASE_REQUEST",
      entityId: id,
      status: input.action === "approve" ? "APPROVED" : input.action === "reject" ? "REJECTED" : "CHANGES_REQUESTED",
      title: `${pr.number}: ${pr.title}`,
      requestedBy: pr.requesterId,
      decidedBy: ctx.userId,
      comment: input.comment ?? null,
      decidedAt: now,
    });
  }
  await audit(tx, ctx, `pr.${input.action}`, "purchase_request", id, { from: pr.status, to: check.to });
  return { id, status: check.to };
}
