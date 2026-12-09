import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmGateway } from "../src/ai/llm/gateway.js";
import { LlmError } from "../src/ai/llm/errors.js";
import { MockProvider, mockFaults, registerMockHandler } from "../src/ai/llm/mock-provider.js";
import { TenantRateLimiter } from "../src/ai/llm/rate-limiter.js";
import type { UsageRecord } from "../src/ai/llm/usage-recorder.js";

const AGENT = "gateway-test";
const ctx = { orgId: "00000000-0000-0000-0000-000000000001", agent: AGENT };
const Schema = z.object({ supplier: z.string(), total: z.number() });

let records: UsageRecord[] = [];
function makeGateway(overrides: Partial<ConstructorParameters<typeof LlmGateway>[0]> = {}) {
  return new LlmGateway({
    provider: new MockProvider(),
    primaryModel: "mock-claude",
    fallbackModel: "mock-claude-fallback",
    maxRetries: 2,
    timeoutMs: 200,
    defaultEffort: "low",
    rateLimiter: new TenantRateLimiter(1000),
    baseBackoffMs: 1,
    maxBackoffMs: 2,
    sleep: async () => {},
    record: async (r) => {
      records.push(r);
    },
    ...overrides,
  });
}

const req = { system: "Extract.", messages: [{ role: "user" as const, content: "hello" }] };

beforeEach(() => {
  records = [];
  mockFaults.clear();
  registerMockHandler(AGENT, () => ({ object: { supplier: "Acme", total: 100 } }));
});

describe("LLM gateway reliability", () => {
  it("returns validated structured output and records usage", async () => {
    const r = await makeGateway().generateObject(ctx, req, Schema);
    expect(r.object).toEqual({ supplier: "Acme", total: 100 });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: "SUCCESS", attempts: 1, fallbackUsed: false });
    expect(records[0]!.inputTokens).toBeGreaterThan(0);
    expect(records[0]!.promptSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("retries transient failures (429) and succeeds on the same model", async () => {
    mockFaults.inject(AGENT, "RATE_LIMITED", 2);
    const r = await makeGateway().generateObject(ctx, req, Schema);
    expect(r.fallbackUsed).toBe(false);
    expect(records[0]).toMatchObject({ status: "SUCCESS", attempts: 3 });
  });

  it("falls back to the secondary model when the primary keeps failing", async () => {
    mockFaults.inject(AGENT, "OVERLOADED", 3, "mock-claude");
    const r = await makeGateway().generateObject(ctx, req, Schema);
    expect(r.fallbackUsed).toBe(true);
    expect(r.model).toBe("mock-claude-fallback");
    expect(records[0]).toMatchObject({ status: "FALLBACK_SUCCESS", attempts: 4, fallbackUsed: true });
  });

  it("falls back on refusal without retrying the same model", async () => {
    mockFaults.inject(AGENT, "REFUSAL", 1, "mock-claude");
    const r = await makeGateway().generateObject(ctx, req, Schema);
    expect(r.model).toBe("mock-claude-fallback");
    expect(records[0]!.attempts).toBe(2);
  });

  it("does not retry or fall back on bad requests", async () => {
    mockFaults.inject(AGENT, "BAD_REQUEST", 5);
    await expect(makeGateway().generateObject(ctx, req, Schema)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(records[0]).toMatchObject({ status: "ERROR", attempts: 1, errorCode: "BAD_REQUEST" });
  });

  it("repairs invalid JSON with one corrective turn", async () => {
    mockFaults.inject(AGENT, "INVALID_JSON", 1);
    const r = await makeGateway().generateObject(ctx, req, Schema);
    expect(r.object.supplier).toBe("Acme");
    expect(records[0]!.attempts).toBe(2);
  });

  it("fails with SCHEMA_VALIDATION when output never matches the schema", async () => {
    registerMockHandler(AGENT, () => ({ object: { supplier: 42 } }));
    await expect(makeGateway().generateObject(ctx, req, Schema)).rejects.toMatchObject({ code: "SCHEMA_VALIDATION" });
    expect(records[0]).toMatchObject({ status: "ERROR", errorCode: "SCHEMA_VALIDATION", fallbackUsed: true });
  });

  it("enforces a per-attempt timeout", async () => {
    registerMockHandler(AGENT, () => new Promise((r) => setTimeout(() => r({ object: { supplier: "x", total: 1 } }), 1_000)));
    await expect(makeGateway({ timeoutMs: 20, maxRetries: 0, fallbackModel: null }).generateObject(ctx, req, Schema)).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("applies the per-tenant rate limit before calling the provider", async () => {
    const g = makeGateway({ rateLimiter: new TenantRateLimiter(1) });
    await g.generateObject(ctx, req, Schema);
    await expect(g.generateObject(ctx, req, Schema)).rejects.toBeInstanceOf(LlmError);
    // other tenants are unaffected
    await expect(g.generateObject({ ...ctx, orgId: "00000000-0000-0000-0000-000000000002" }, req, Schema)).resolves.toBeTruthy();
  });

  it("never records prompt content", async () => {
    await makeGateway().generateObject(ctx, { system: "SECRET-SYSTEM", messages: [{ role: "user", content: "SECRET-DOC" }] }, Schema);
    expect(JSON.stringify(records)).not.toMatch(/SECRET/);
  });
});
