import { LlmError } from "./errors.js";

/**
 * Per-tenant sliding-window limiter for outbound LLM calls.
 *
 * Protects the shared provider quota from one noisy tenant (or a runaway
 * agent loop). In-memory per process — fine for one API + one worker; a
 * multi-instance deployment would move this to Postgres/Redis.
 */
export class TenantRateLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs = 60_000,
  ) {}

  take(orgId: string, now = Date.now()): void {
    const recent = (this.windows.get(orgId) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.maxPerWindow) {
      const retryAfterSec = Math.ceil((this.windowMs - (now - recent[0]!)) / 1000);
      this.windows.set(orgId, recent);
      throw new LlmError("RATE_LIMITED", "Organization AI rate limit reached", retryAfterSec);
    }
    recent.push(now);
    this.windows.set(orgId, recent);
  }

  reset(): void {
    this.windows.clear();
  }
}
