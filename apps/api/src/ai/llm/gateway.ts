/**
 * LLM Gateway — the single door every agent uses to reach a model.
 *
 * Responsibilities (in order of a call):
 *  1. per-tenant rate limit                        (TenantRateLimiter)
 *  2. per-attempt timeout                          (AbortController deadline)
 *  3. retries with exponential backoff + jitter,   (only for retryable codes;
 *     honouring provider retry-after                 400/401 fail fast)
 *  4. response checks: refusal / truncation
 *  5. structured output: JSON parse + zod validation, one "repair" turn
 *  6. model fallback (primary → fallback) when the failure is fallback-worthy
 *  7. metering: tokens, cost, latency, attempts → ai_calls (metadata only)
 *
 * Agents never see provider exceptions — only a value or an LlmError.
 */
import { createHash, randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { config } from "../../config.js";
import { logger } from "../../core/logger.js";
import { AnthropicProvider } from "./anthropic-provider.js";
import { LlmError } from "./errors.js";
import { MockProvider } from "./mock-provider.js";
import { TenantRateLimiter } from "./rate-limiter.js";
import { recordUsage } from "./usage-recorder.js";
import type {
  CallContext,
  Effort,
  LlmContentBlock,
  LlmMessage,
  LlmProvider,
  LlmToolDefinition,
  ProviderRequest,
  ProviderResponse,
} from "./types.js";

export interface GenerateRequest {
  system: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  maxTokens?: number;
  effort?: Effort;
}

export interface GenerateResult {
  content: LlmContentBlock[];
  assistantContent: unknown[];
  stopReason: ProviderResponse["stopReason"];
  model: string;
  fallbackUsed: boolean;
  usage: { inputTokens: number; outputTokens: number };
  traceId: string;
}

export interface ObjectResult<T> extends Omit<GenerateResult, "content" | "assistantContent" | "stopReason"> {
  object: T;
}

/** Thrown by a response validator to request one corrective turn on the same model. */
class RepairNeeded extends Error {
  constructor(public readonly instruction: string) {
    super("repair needed");
  }
}

export interface GatewayOptions {
  provider: LlmProvider;
  primaryModel: string;
  fallbackModel: string | null;
  maxRetries: number;
  timeoutMs: number;
  defaultEffort: Effort;
  rateLimiter: TenantRateLimiter;
  baseBackoffMs: number;
  maxBackoffMs: number;
  sleep?: (ms: number) => Promise<void>;
  record?: typeof recordUsage;
}

export class LlmGateway {
  constructor(private readonly opts: GatewayOptions) {}

  get providerName() {
    return this.opts.provider.name;
  }

  /** Free-form generation (text and/or tool calls). */
  async generate(ctx: CallContext, req: GenerateRequest): Promise<GenerateResult> {
    const { value, meta } = await this.execute(ctx, req, undefined, (res) => res);
    return { ...meta, content: value.content, assistantContent: value.assistantContent, stopReason: value.stopReason };
  }

  /**
   * Structured generation: the model must return one JSON object matching
   * `schema`. Invalid output gets one repair turn with the validation errors,
   * then falls back to the secondary model, then fails with SCHEMA_VALIDATION.
   */
  async generateObject<T>(ctx: CallContext, req: GenerateRequest, schema: ZodType<T>): Promise<ObjectResult<T>> {
    const { value, meta } = await this.execute(ctx, req, schema, (res) => {
      const text = res.content.find((b) => b.type === "text")?.text ?? "";
      let json: unknown;
      try {
        json = JSON.parse(stripFences(text));
      } catch {
        throw new RepairNeeded("Your previous reply was not valid JSON. Reply with only the JSON object.");
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 10).map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
        throw new RepairNeeded(`Your previous JSON failed validation:\n${issues}\nReturn a corrected JSON object only.`);
      }
      return parsed.data;
    });
    return { ...meta, object: value };
  }

  // ------------------------------------------------------------------ internals

  private async execute<T>(
    ctx: CallContext,
    req: GenerateRequest,
    outputSchema: ZodType | undefined,
    accept: (res: ProviderResponse) => T,
  ): Promise<{ value: T; meta: Omit<GenerateResult, "content" | "assistantContent" | "stopReason"> }> {
    const traceId = ctx.traceId ?? randomUUID();
    const started = Date.now();
    const promptSha256 = createHash("sha256").update(req.system).update(JSON.stringify(req.messages)).digest("hex");
    const usage = { inputTokens: 0, outputTokens: 0 };
    let attempts = 0;

    this.opts.rateLimiter.take(ctx.orgId);

    const models = [this.opts.primaryModel, ...(this.opts.fallbackModel && this.opts.fallbackModel !== this.opts.primaryModel ? [this.opts.fallbackModel] : [])];
    let lastError: LlmError | undefined;
    let triedFallback = false;

    for (const [modelIndex, model] of models.entries()) {
      const fallbackUsed = modelIndex > 0;
      triedFallback ||= fallbackUsed;
      if (fallbackUsed) logger.warn({ traceId, agent: ctx.agent, from: models[0], to: model, reason: lastError?.code }, "llm model fallback");

      let messages = req.messages;
      let repaired = false;
      for (let retry = 0; retry <= this.opts.maxRetries; retry++) {
        attempts++;
        try {
          const res = await this.callOnce({
            agent: ctx.agent,
            model,
            system: req.system,
            messages,
            tools: req.tools,
            maxTokens: req.maxTokens ?? 8192,
            effort: req.effort ?? this.opts.defaultEffort,
            outputSchema,
          });
          usage.inputTokens += res.usage.inputTokens;
          usage.outputTokens += res.usage.outputTokens;

          if (res.stopReason === "refusal") throw new LlmError("REFUSAL", "Model declined the request");
          if (res.stopReason === "max_tokens") throw new LlmError("TRUNCATED", "Model output was truncated");

          let value: T;
          try {
            value = accept(res);
          } catch (e) {
            if (e instanceof RepairNeeded && !repaired) {
              repaired = true;
              messages = [...messages, { role: "assistant", content: res.assistantContent }, { role: "user", content: e.instruction }];
              retry--; // a repair turn is not a transport retry
              continue;
            }
            if (e instanceof RepairNeeded) throw new LlmError("SCHEMA_VALIDATION", "Model output failed schema validation after repair");
            throw e;
          }

          const meta = { model: res.model, fallbackUsed, usage, traceId };
          await this.record(ctx, { traceId, model: res.model, status: fallbackUsed ? "FALLBACK_SUCCESS" : "SUCCESS", usage, started, attempts, fallbackUsed, promptSha256 });
          return { value, meta };
        } catch (e) {
          const err = e instanceof LlmError ? e : new LlmError("UNKNOWN", "Unexpected LLM failure");
          lastError = err;
          if (!err.retryable || retry === this.opts.maxRetries) break;
          const delay = this.backoff(retry, err.retryAfterSec);
          logger.warn({ traceId, agent: ctx.agent, model, code: err.code, attempt: attempts, delayMs: delay }, "llm retry");
          await (this.opts.sleep ?? sleep)(delay);
        }
      }
      if (!lastError?.fallbackWorthy) break;
    }

    const err = lastError ?? new LlmError("UNKNOWN", "LLM call failed");
    await this.record(ctx, { traceId, model: models[0]!, status: "ERROR", usage, started, attempts, fallbackUsed: triedFallback, promptSha256, errorCode: err.code });
    throw err;
  }

  private async callOnce(req: Omit<ProviderRequest, "signal">): Promise<ProviderResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    try {
      return await Promise.race([
        this.opts.provider.call({ ...req, signal: controller.signal }),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () => reject(new LlmError("TIMEOUT", `LLM call exceeded ${this.opts.timeoutMs}ms`))),
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Exponential backoff with full jitter; provider retry-after wins when larger. */
  private backoff(retry: number, retryAfterSec?: number): number {
    const exp = Math.min(this.opts.maxBackoffMs, this.opts.baseBackoffMs * 2 ** retry);
    const jittered = Math.round(Math.random() * exp);
    return Math.max(jittered, (retryAfterSec ?? 0) * 1000);
  }

  private async record(
    ctx: CallContext,
    r: { traceId: string; model: string; status: "SUCCESS" | "ERROR" | "FALLBACK_SUCCESS"; usage: { inputTokens: number; outputTokens: number }; started: number; attempts: number; fallbackUsed: boolean; promptSha256: string; errorCode?: string },
  ) {
    await (this.opts.record ?? recordUsage)({
      orgId: ctx.orgId,
      workflowRunId: ctx.workflowRunId,
      traceId: r.traceId,
      agent: ctx.agent,
      provider: this.opts.provider.name,
      model: r.model,
      status: r.status,
      inputTokens: r.usage.inputTokens,
      outputTokens: r.usage.outputTokens,
      latencyMs: Date.now() - r.started,
      attempts: r.attempts,
      fallbackUsed: r.fallbackUsed,
      errorCode: r.errorCode,
      promptSha256: r.promptSha256,
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function stripFences(text: string): string {
  const t = text.trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1]! : t;
}

// ------------------------------------------------------------------ singleton

let gateway: LlmGateway | undefined;

export function getGateway(): LlmGateway {
  if (!gateway) {
    const isMock = config.AI_PROVIDER === "mock";
    gateway = new LlmGateway({
      provider: isMock ? new MockProvider() : new AnthropicProvider(config.ANTHROPIC_API_KEY, config.AI_TIMEOUT_MS),
      primaryModel: isMock ? "mock-claude" : config.AI_MODEL_PRIMARY,
      fallbackModel: isMock ? "mock-claude-fallback" : config.AI_MODEL_FALLBACK,
      maxRetries: config.AI_MAX_RETRIES,
      timeoutMs: config.AI_TIMEOUT_MS,
      defaultEffort: config.AI_EFFORT,
      rateLimiter: new TenantRateLimiter(config.AI_ORG_RATE_LIMIT_PER_MIN),
      baseBackoffMs: config.NODE_ENV === "test" ? 1 : 500,
      maxBackoffMs: config.NODE_ENV === "test" ? 5 : 8_000,
    });
  }
  return gateway;
}

/** Tests/evals can swap in a gateway with custom options. */
export function setGateway(g: LlmGateway | undefined): void {
  gateway = g;
}
