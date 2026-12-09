/**
 * Normalised AI failure taxonomy. Agents and the workflow engine reason about
 * these codes; raw provider errors (which may echo request content) never
 * leave the gateway.
 */
export type LlmErrorCode =
  | "RATE_LIMITED" // provider 429 or our own per-tenant limiter
  | "OVERLOADED" // 529 / 503
  | "TIMEOUT"
  | "CONNECTION"
  | "SERVER_ERROR"
  | "REFUSAL" // model declined (stop_reason=refusal)
  | "TRUNCATED" // hit max_tokens
  | "SCHEMA_VALIDATION" // output didn't match the expected schema after repair
  | "BAD_REQUEST"
  | "AUTH"
  | "UNKNOWN";

const RETRYABLE: ReadonlySet<LlmErrorCode> = new Set(["RATE_LIMITED", "OVERLOADED", "TIMEOUT", "CONNECTION", "SERVER_ERROR"]);
/** Errors where trying a different model can help. */
const FALLBACK_WORTHY: ReadonlySet<LlmErrorCode> = new Set([...RETRYABLE, "REFUSAL", "TRUNCATED", "SCHEMA_VALIDATION"]);

export class LlmError extends Error {
  constructor(
    public readonly code: LlmErrorCode,
    message: string,
    /** Seconds the provider asked us to wait (retry-after), if any. */
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
  get retryable() {
    return RETRYABLE.has(this.code);
  }
  get fallbackWorthy() {
    return FALLBACK_WORTHY.has(this.code);
  }
}

export const isLlmError = (e: unknown): e is LlmError => e instanceof LlmError;
