import { aiCalls } from "../../db/schema.js";
import { systemContext, withTenant } from "../../db/tenant.js";
import { logger } from "../../core/logger.js";
import { estimateCostUsd } from "./model-pricing.js";

export interface UsageRecord {
  orgId: string;
  workflowRunId?: string | null;
  traceId: string;
  agent: string;
  provider: string;
  model: string;
  status: "SUCCESS" | "ERROR" | "FALLBACK_SUCCESS";
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  attempts: number;
  fallbackUsed: boolean;
  errorCode?: string | null;
  promptSha256: string;
}

/**
 * Persists one row per logical LLM call (all attempts summed) for the
 * observability dashboard. Metadata only — no prompt or completion text.
 * Runs in its own transaction so usage is recorded even when the caller's
 * business transaction later rolls back. Never throws.
 */
export async function recordUsage(r: UsageRecord): Promise<void> {
  const costUsd = estimateCostUsd(r.model, r.inputTokens, r.outputTokens);
  try {
    await withTenant(systemContext(r.orgId), (tx) =>
      tx.insert(aiCalls).values({
        organizationId: r.orgId,
        workflowRunId: r.workflowRunId ?? null,
        traceId: r.traceId,
        agent: r.agent,
        provider: r.provider,
        model: r.model,
        status: r.status,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd,
        latencyMs: r.latencyMs,
        attempts: r.attempts,
        fallbackUsed: r.fallbackUsed,
        errorCode: r.errorCode ?? null,
        promptSha256: r.promptSha256,
      }),
    );
  } catch (err) {
    logger.warn({ err: (err as Error).message, traceId: r.traceId }, "failed to record AI usage");
  }
  logger.info(
    {
      traceId: r.traceId,
      agent: r.agent,
      model: r.model,
      status: r.status,
      attempts: r.attempts,
      fallbackUsed: r.fallbackUsed,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      costUsd,
      latencyMs: r.latencyMs,
      errorCode: r.errorCode ?? undefined,
    },
    "llm call",
  );
}
