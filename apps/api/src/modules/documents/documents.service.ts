import { createHash } from "node:crypto";
import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { z } from "zod";
import { DOCUMENT_KINDS, DOCUMENT_STATUSES, type DocumentKind } from "@procureiq/shared";
import type { Tx } from "../../db/client.js";
import { sequential } from "../../db/sequential.js";
import { documents, purchaseRequests, suppliers } from "../../db/schema.js";
import type { TenantContext } from "../../db/tenant.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { audit } from "../../core/audit.js";
import { offsetOf, PageQuery } from "../../core/pagination.js";
import { scanForInjection } from "../../ai/security/injection-scanner.js";
import { detectType, extractPlainText, MIME_BY_TYPE } from "./text-extraction.js";
import { saveBlob } from "./storage.js";

export const KNOWLEDGE_KINDS: DocumentKind[] = ["POLICY", "GUIDELINE", "CONTRACT"];

export const UploadFields = z
  .object({
    kind: z.enum(DOCUMENT_KINDS),
    title: z.string().min(1).max(200).optional(),
    purchaseRequestId: z.string().uuid().optional(),
    supplierId: z.string().uuid().optional(),
  })
  .refine((f) => f.kind !== "QUOTATION" || (f.purchaseRequestId && f.supplierId), {
    message: "Quotations must reference a purchaseRequestId and a supplierId",
  });

export const DocumentFilter = PageQuery.extend({
  kind: z.enum(DOCUMENT_KINDS).optional(),
  status: z.enum(DOCUMENT_STATUSES).optional(),
  purchaseRequestId: z.string().uuid().optional(),
  flagged: z.coerce.boolean().optional(),
});

export interface UploadInput {
  filename: string;
  bytes: Buffer;
  fields: z.infer<typeof UploadFields>;
}

/** Columns safe to return in lists (no full text). */
const summaryColumns = {
  id: documents.id,
  kind: documents.kind,
  title: documents.title,
  filename: documents.filename,
  mimeType: documents.mimeType,
  sizeBytes: documents.sizeBytes,
  status: documents.status,
  injectionFindings: documents.injectionFindings,
  supplierId: documents.supplierId,
  purchaseRequestId: documents.purchaseRequestId,
  error: documents.error,
  createdAt: documents.createdAt,
};

export async function uploadDocument(tx: Tx, ctx: TenantContext, orgId: string, input: UploadInput) {
  const { fields } = input;

  // Referenced records must belong to this tenant (RLS makes foreign ids invisible → 404).
  if (fields.purchaseRequestId) {
    const [pr] = await tx.select({ status: purchaseRequests.status }).from(purchaseRequests).where(and(eq(purchaseRequests.id, fields.purchaseRequestId), eq(purchaseRequests.organizationId, orgId)));
    if (!pr) throw notFound("Purchase request");
    if (fields.kind === "QUOTATION" && !["SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(pr.status)) {
      throw badRequest(`Quotations can only be attached to submitted, in-review or approved requests (status is ${pr.status})`);
    }
  }
  if (fields.supplierId) {
    const [s] = await tx.select({ status: suppliers.status }).from(suppliers).where(and(eq(suppliers.id, fields.supplierId), eq(suppliers.organizationId, orgId)));
    if (!s) throw notFound("Supplier");
  }

  const type = detectType(input.filename, input.bytes);
  const { text } = await extractPlainText(type, input.bytes);
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");

  const [existing] = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.organizationId, orgId), eq(documents.sha256, sha256)));
  if (existing) throw conflict("This file has already been uploaded", { documentId: existing.id });

  const scan = scanForInjection(text);
  const storagePath = await saveBlob(orgId, sha256, type, input.bytes);

  const [doc] = await tx
    .insert(documents)
    .values({
      organizationId: orgId,
      kind: fields.kind,
      title: fields.title ?? input.filename.replace(/\.[^.]+$/, ""),
      filename: safeFilename(input.filename),
      mimeType: MIME_BY_TYPE[type],
      sizeBytes: input.bytes.length,
      sha256,
      storagePath,
      status: "UPLOADED",
      textContent: text,
      injectionFindings: scan.findings,
      supplierId: fields.supplierId ?? null,
      purchaseRequestId: fields.purchaseRequestId ?? null,
      uploadedBy: ctx.userId,
    })
    .returning(summaryColumns);

  // Audit ids and counts only — never document text.
  await audit(tx, ctx, "document.upload", "document", doc!.id, {
    kind: fields.kind,
    sizeBytes: input.bytes.length,
    injectionFlagged: scan.flagged,
    injectionFindings: scan.findings.length,
  });
  return { ...doc!, injectionFlagged: scan.flagged, injectionRiskScore: scan.riskScore };
}

export async function listDocuments(tx: Tx, ctx: TenantContext, f: z.infer<typeof DocumentFilter>) {
  const where: (SQL | undefined)[] = [ctx.orgId ? eq(documents.organizationId, ctx.orgId) : undefined];
  if (f.kind) where.push(eq(documents.kind, f.kind));
  if (f.status) where.push(eq(documents.status, f.status));
  if (f.purchaseRequestId) where.push(eq(documents.purchaseRequestId, f.purchaseRequestId));
  const cond = and(...where);
  const [items, [{ total } = { total: 0 }]] = await sequential([
    tx.select(summaryColumns).from(documents).where(cond).orderBy(desc(documents.createdAt)).limit(f.pageSize).offset(offsetOf(f)),
    tx.select({ total: count() }).from(documents).where(cond),
  ]);
  const filtered = f.flagged === undefined ? items : items.filter((d) => (d.injectionFindings.length > 0) === f.flagged);
  return { items: filtered, total, page: f.page, pageSize: f.pageSize };
}

export async function getDocument(tx: Tx, ctx: TenantContext, id: string, opts: { includeText: boolean }) {
  const [doc] = await tx
    .select({ ...summaryColumns, sha256: documents.sha256, storagePath: documents.storagePath, textContent: documents.textContent })
    .from(documents)
    .where(and(eq(documents.id, id), ctx.orgId ? eq(documents.organizationId, ctx.orgId) : undefined));
  if (!doc) throw notFound("Document");
  const { textContent, storagePath, ...rest } = doc;
  return { ...rest, storagePath, text: opts.includeText ? textContent : undefined, textLength: textContent?.length ?? 0 };
}

export async function setDocumentStatus(tx: Tx, ids: string[], status: (typeof DOCUMENT_STATUSES)[number], error: string | null = null) {
  if (!ids.length) return;
  await tx.update(documents).set({ status, error }).where(inArray(documents.id, ids));
}

function safeFilename(name: string): string {
  return name.replace(/[/\\]/g, "_").replace(/[^\w.\- ()]/g, "").slice(0, 150) || "document";
}
