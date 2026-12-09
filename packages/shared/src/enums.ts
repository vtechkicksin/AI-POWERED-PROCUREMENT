// Single source of truth for enums used by the DB schema, API and web app.

export const ROLES = [
  "SUPER_ADMIN",
  "ORG_ADMIN",
  "PROCUREMENT_MANAGER",
  "APPROVER",
  "EMPLOYEE",
] as const;
export type Role = (typeof ROLES)[number];

export const PR_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "REJECTED",
  "ORDERED",
  "CANCELLED",
] as const;
export type PrStatus = (typeof PR_STATUSES)[number];

export const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SUPPLIER_STATUSES = ["ACTIVE", "INACTIVE", "BLOCKED"] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const DOCUMENT_KINDS = ["QUOTATION", "CONTRACT", "POLICY", "GUIDELINE", "OTHER"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_STATUSES = ["UPLOADED", "PROCESSING", "PROCESSED", "FAILED"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const QUOTATION_STATUSES = [
  "EXTRACTED",
  "NEEDS_REVIEW",
  "VERIFIED",
  "SELECTED",
  "REJECTED",
] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

export const WORKFLOW_STATUSES = [
  "PENDING",
  "RUNNING",
  "WAITING_APPROVAL",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export const STEP_STATUSES = ["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "SKIPPED", "WAITING"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const JOB_STATUSES = ["QUEUED", "RUNNING", "DONE", "FAILED"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const APPROVAL_ENTITIES = [
  "PURCHASE_REQUEST",
  "EXTRACTION",
  "RECOMMENDATION",
  "PURCHASE_ORDER",
  "TOOL_ACTION",
] as const;
export type ApprovalEntity = (typeof APPROVAL_ENTITIES)[number];

export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CHANGES_REQUESTED"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const PO_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "ISSUED", "CANCELLED"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const TOOL_INVOCATION_STATUSES = [
  "EXECUTED",
  "PENDING_CONFIRMATION",
  "CONFIRMED",
  "REJECTED",
  "DENIED",
  "FAILED",
] as const;
export type ToolInvocationStatus = (typeof TOOL_INVOCATION_STATUSES)[number];

export const AI_CALL_STATUSES = ["SUCCESS", "ERROR", "FALLBACK_SUCCESS"] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];
