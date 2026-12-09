/**
 * Database schema (PostgreSQL 16 + pgvector).
 *
 * Conventions
 *  - UUID primary keys (non-guessable across tenants).
 *  - Every tenant-owned table has `organization_id` and is protected by a
 *    Row-Level Security policy (see migrations/0001_rls_and_search.sql).
 *  - Money is `numeric(14,2)`; it comes back from pg as a string and is only
 *    ever manipulated with decimal.js in domain/pricing.ts — never floats.
 *  - JSON columns hold *validated* structures (zod schemas in ai/schemas).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import {
  AI_CALL_STATUSES,
  APPROVAL_ENTITIES,
  APPROVAL_STATUSES,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  JOB_STATUSES,
  PO_STATUSES,
  PR_STATUSES,
  PRIORITIES,
  QUOTATION_STATUSES,
  RISK_LEVELS,
  ROLES,
  STEP_STATUSES,
  SUPPLIER_STATUSES,
  TOOL_INVOCATION_STATUSES,
  WORKFLOW_STATUSES,
} from "@procureiq/shared";

export const EMBEDDING_DIM = 384;

// ---------------------------------------------------------------- enums
export const roleEnum = pgEnum("role", ROLES);
export const prStatusEnum = pgEnum("pr_status", PR_STATUSES);
export const priorityEnum = pgEnum("priority", PRIORITIES);
export const supplierStatusEnum = pgEnum("supplier_status", SUPPLIER_STATUSES);
export const riskLevelEnum = pgEnum("risk_level", RISK_LEVELS);
export const documentKindEnum = pgEnum("document_kind", DOCUMENT_KINDS);
export const documentStatusEnum = pgEnum("document_status", DOCUMENT_STATUSES);
export const quotationStatusEnum = pgEnum("quotation_status", QUOTATION_STATUSES);
export const workflowStatusEnum = pgEnum("workflow_status", WORKFLOW_STATUSES);
export const stepStatusEnum = pgEnum("step_status", STEP_STATUSES);
export const jobStatusEnum = pgEnum("job_status", JOB_STATUSES);
export const approvalEntityEnum = pgEnum("approval_entity", APPROVAL_ENTITIES);
export const approvalStatusEnum = pgEnum("approval_status", APPROVAL_STATUSES);
export const poStatusEnum = pgEnum("po_status", PO_STATUSES);
export const toolInvocationStatusEnum = pgEnum("tool_invocation_status", TOOL_INVOCATION_STATUSES);
export const aiCallStatusEnum = pgEnum("ai_call_status", AI_CALL_STATUSES);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

const money = (name: string) => numeric(name, { precision: 14, scale: 2 });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const orgId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

// ---------------------------------------------------------------- tenancy & identity
export type ScoringWeights = {
  cost: number;
  delivery: number;
  availability: number;
  paymentTerms: number;
  performance: number;
  risk: number;
};

export type OrgSettings = {
  /** Supplier-comparison weights; normalised to sum 1 at use time. */
  scoringWeights: ScoringWeights;
  /** PR/PO above this grand total need an APPROVER (not just ORG_ADMIN). */
  approvalThreshold: number;
  currency: string;
  /** Extraction confidence below this pauses the workflow for human review. */
  minExtractionConfidence: number;
  /** Annual cost of capital used to value longer payment terms (0.08 = 8%). */
  annualCostOfCapital: number;
};

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  settings: jsonb("settings").$type<OrgSettings>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // NULL only for SUPER_ADMIN (platform operator, not bound to a tenant)
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    role: roleEnum("role").notNull(),
    department: text("department"),
    isActive: boolean("is_active").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`), index("users_org_idx").on(t.organizationId)],
);

// ---------------------------------------------------------------- suppliers
export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    contactName: text("contact_name"),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    country: text("country"),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    paymentTermsDays: integer("payment_terms_days").notNull().default(30),
    rating: real("rating").notNull().default(3), // 0..5
    onTimeDeliveryRate: real("on_time_delivery_rate").notNull().default(0.9), // 0..1
    avgDelayDays: real("avg_delay_days").notNull().default(0),
    defectRate: real("defect_rate").notNull().default(0.01), // 0..1
    riskLevel: riskLevelEnum("risk_level").notNull().default("LOW"),
    status: supplierStatusEnum("status").notNull().default("ACTIVE"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("suppliers_org_code_uq").on(t.organizationId, t.code),
    index("suppliers_org_status_idx").on(t.organizationId, t.status),
    index("suppliers_name_trgm_idx").using("gin", sql`${t.name} gin_trgm_ops`),
  ],
);

export const supplierProducts = pgTable(
  "supplier_products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sku: text("sku"),
    unit: text("unit").notNull().default("unit"),
    listPrice: money("list_price"),
    leadTimeDays: integer("lead_time_days"),
    createdAt: createdAt(),
  },
  (t) => [index("supplier_products_supplier_idx").on(t.supplierId)],
);

// ---------------------------------------------------------------- purchase requests
export const purchaseRequests = pgTable(
  "purchase_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    number: text("number").notNull(),
    title: text("title").notNull(),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    department: text("department").notNull(),
    priority: priorityEnum("priority").notNull().default("MEDIUM"),
    status: prStatusEnum("status").notNull().default("DRAFT"),
    estimatedBudget: money("estimated_budget").notNull(),
    currency: text("currency").notNull().default("USD"),
    neededBy: date("needed_by"),
    justification: text("justification"),
    category: text("category"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id),
    decisionComment: text("decision_comment"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("pr_org_number_uq").on(t.organizationId, t.number),
    index("pr_org_status_idx").on(t.organizationId, t.status),
    index("pr_requester_idx").on(t.requesterId),
  ],
);

export const purchaseRequestItems = pgTable(
  "purchase_request_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    purchaseRequestId: uuid("purchase_request_id")
      .notNull()
      .references(() => purchaseRequests.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: text("unit").notNull().default("unit"),
    estimatedUnitPrice: money("estimated_unit_price"),
  },
  (t) => [index("pri_pr_idx").on(t.purchaseRequestId)],
);

// ---------------------------------------------------------------- documents & knowledge base
export type InjectionFinding = { rule: string; severity: "low" | "medium" | "high"; excerpt: string };

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    kind: documentKindEnum("kind").notNull(),
    title: text("title").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storagePath: text("storage_path").notNull(),
    status: documentStatusEnum("status").notNull().default("UPLOADED"),
    /** Extracted plain text. Never written to logs. */
    textContent: text("text_content"),
    injectionFindings: jsonb("injection_findings").$type<InjectionFinding[]>().notNull().default([]),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    purchaseRequestId: uuid("purchase_request_id").references(() => purchaseRequests.id, { onDelete: "set null" }),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("documents_org_kind_idx").on(t.organizationId, t.kind),
    index("documents_pr_idx").on(t.purchaseRequestId),
    uniqueIndex("documents_org_sha_uq").on(t.organizationId, t.sha256),
  ],
);

/** RAG chunks. Same database as business data => FK + RLS + transactional ingest. */
export const kbChunks = pgTable(
  "kb_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    content: text("content").notNull(),
    heading: text("heading"),
    tokenCount: integer("token_count").notNull().default(0),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIM }).notNull(),
    // Full-text index for hybrid (BM25-like) retrieval. Generated, never written by the app.
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(heading, '') || ' ' || content)`,
    ),
    createdAt: createdAt(),
  },
  (t) => [
    index("kb_chunks_doc_idx").on(t.documentId),
    index("kb_chunks_org_idx").on(t.organizationId),
    index("kb_chunks_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("kb_chunks_tsv_gin").using("gin", t.tsv),
  ],
);

// ---------------------------------------------------------------- quotations
export const quotations = pgTable(
  "quotations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    purchaseRequestId: uuid("purchase_request_id")
      .notNull()
      .references(() => purchaseRequests.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
    status: quotationStatusEnum("status").notNull().default("EXTRACTED"),
    quoteNumber: text("quote_number"),
    currency: text("currency").notNull().default("USD"),
    // Totals are recomputed deterministically from line items (domain/pricing.ts)
    subtotal: money("subtotal").notNull().default("0"),
    taxTotal: money("tax_total").notNull().default("0"),
    shippingCost: money("shipping_cost").notNull().default("0"),
    discountTotal: money("discount_total").notNull().default("0"),
    grandTotal: money("grand_total").notNull().default("0"),
    /** Grand total as printed on the document — kept to detect arithmetic mismatches. */
    statedGrandTotal: money("stated_grand_total"),
    deliveryDays: integer("delivery_days"),
    paymentTermsDays: integer("payment_terms_days"),
    validUntil: date("valid_until"),
    terms: jsonb("terms").$type<string[]>().notNull().default([]),
    extraction: jsonb("extraction").$type<Record<string, unknown>>(), // validated raw AI output
    corrections: jsonb("corrections").$type<Array<{ field: string; from: unknown; to: unknown; by: string; at: string }>>()
      .notNull()
      .default([]),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    confidence: real("confidence"),
    verifiedBy: uuid("verified_by").references(() => users.id),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("quotations_pr_idx").on(t.purchaseRequestId),
    index("quotations_supplier_idx").on(t.supplierId),
    index("quotations_org_status_idx").on(t.organizationId, t.status),
  ],
);

export const quotationItems = pgTable(
  "quotation_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    quotationId: uuid("quotation_id")
      .notNull()
      .references(() => quotations.id, { onDelete: "cascade" }),
    productName: text("product_name").notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: text("unit").notNull().default("unit"),
    unitPrice: money("unit_price").notNull(),
    taxRate: numeric("tax_rate", { precision: 6, scale: 4 }).notNull().default("0"), // 0.18 = 18%
    lineTotal: money("line_total").notNull(),
    available: boolean("available").notNull().default(true),
  },
  (t) => [index("quotation_items_q_idx").on(t.quotationId)],
);

// ---------------------------------------------------------------- workflow engine
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    purchaseRequestId: uuid("purchase_request_id").references(() => purchaseRequests.id, { onDelete: "cascade" }),
    definition: text("definition").notNull(), // e.g. "procurement_analysis"
    status: workflowStatusEnum("status").notNull().default("PENDING"),
    currentStep: text("current_step"),
    /** Small, validated inputs (ids, options) — outputs live on steps. */
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("wf_runs_org_status_idx").on(t.organizationId, t.status), index("wf_runs_pr_idx").on(t.purchaseRequestId)],
);

export const workflowSteps = pgTable(
  "workflow_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    runId: uuid("run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    status: stepStatusEnum("status").notNull().default("PENDING"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    /** Hash of the step's inputs: a SUCCEEDED step with the same hash is never re-run. */
    inputHash: text("input_hash"),
    output: jsonb("output").$type<unknown>(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("wf_steps_run_name_uq").on(t.runId, t.name)],
);

/** Durable job queue. Deliberately NOT under RLS: the worker claims jobs across tenants,
 *  then switches into the job's tenant context before touching any tenant data. */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: jobStatusEnum("status").notNull().default("QUEUED"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_claim_idx").on(t.status, t.runAt)],
);

// ---------------------------------------------------------------- human-in-the-loop
export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    entityType: approvalEntityEnum("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    workflowRunId: uuid("workflow_run_id").references(() => workflowRuns.id, { onDelete: "cascade" }),
    status: approvalStatusEnum("status").notNull().default("PENDING"),
    title: text("title").notNull(),
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    requestedBy: uuid("requested_by").references(() => users.id),
    decidedBy: uuid("decided_by").references(() => users.id),
    comment: text("comment"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("approvals_org_status_idx").on(t.organizationId, t.status),
    index("approvals_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("comments_entity_idx").on(t.entityType, t.entityId)],
);

// ---------------------------------------------------------------- purchase orders
export type PoSnapshot = {
  quotation: Record<string, unknown>;
  pricing: Record<string, string>;
  approvals: Array<{ entity: string; status: string; by: string | null; comment: string | null; at: string | null }>;
  policyReferences: Array<{ documentId: string; documentTitle: string; chunkId: string; excerpt: string }>;
  recommendation?: Record<string, unknown>;
};

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    number: text("number").notNull(),
    purchaseRequestId: uuid("purchase_request_id")
      .notNull()
      .references(() => purchaseRequests.id),
    quotationId: uuid("quotation_id")
      .notNull()
      .references(() => quotations.id),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    workflowRunId: uuid("workflow_run_id").references(() => workflowRuns.id, { onDelete: "set null" }),
    status: poStatusEnum("status").notNull().default("DRAFT"),
    currency: text("currency").notNull().default("USD"),
    subtotal: money("subtotal").notNull(),
    taxTotal: money("tax_total").notNull(),
    shippingCost: money("shipping_cost").notNull().default("0"),
    discountTotal: money("discount_total").notNull().default("0"),
    grandTotal: money("grand_total").notNull(),
    expectedDelivery: date("expected_delivery"),
    paymentTermsDays: integer("payment_terms_days"),
    /** Immutable copy of everything the decision was based on. */
    snapshot: jsonb("snapshot").$type<PoSnapshot>().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("po_org_number_uq").on(t.organizationId, t.number),
    index("po_org_status_idx").on(t.organizationId, t.status),
  ],
);

export const purchaseOrderItems = pgTable(
  "purchase_order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    productName: text("product_name").notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: text("unit").notNull().default("unit"),
    unitPrice: money("unit_price").notNull(),
    taxRate: numeric("tax_rate", { precision: 6, scale: 4 }).notNull().default("0"),
    lineTotal: money("line_total").notNull(),
  },
  (t) => [index("poi_po_idx").on(t.purchaseOrderId)],
);

// ---------------------------------------------------------------- AI tools & observability
export const toolInvocations = pgTable(
  "tool_invocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    userId: uuid("user_id").references(() => users.id),
    workflowRunId: uuid("workflow_run_id").references(() => workflowRuns.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    status: toolInvocationStatusEnum("status").notNull(),
    result: jsonb("result").$type<unknown>(),
    error: text("error"),
    confirmedBy: uuid("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("tool_inv_org_status_idx").on(t.organizationId, t.status)],
);

/** One row per LLM request attempt. Never stores prompt/response content — only metadata. */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: orgId(),
    workflowRunId: uuid("workflow_run_id"),
    traceId: text("trace_id").notNull(),
    agent: text("agent").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: aiCallStatusEnum("status").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    latencyMs: integer("latency_ms").notNull().default(0),
    attempts: integer("attempts").notNull().default(1),
    fallbackUsed: boolean("fallback_used").notNull().default(false),
    errorCode: text("error_code"),
    promptSha256: text("prompt_sha256"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_calls_org_created_idx").on(t.organizationId, t.createdAt), index("ai_calls_run_idx").on(t.workflowRunId)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("audit_org_created_idx").on(t.organizationId, t.createdAt)],
);
