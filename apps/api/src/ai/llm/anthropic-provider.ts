import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { LlmError } from "./errors.js";
import type { LlmContentBlock, LlmProvider, ProviderRequest, ProviderResponse } from "./types.js";

/**
 * Thin adapter over the official Anthropic SDK.
 *
 * - SDK retries are disabled (maxRetries: 0): the gateway owns one retry policy
 *   for every provider so attempts are metered and testable.
 * - No `temperature` (rejected on current models) and no `thinking` override:
 *   current models think adaptively; depth is controlled with `effort`.
 * - Structured output uses `output_config.format` (JSON schema from zod); the
 *   gateway still re-validates the result with the same zod schema.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(apiKey: string | undefined, timeoutMs: number) {
    this.client = new Anthropic({ apiKey, maxRetries: 0, timeout: timeoutMs });
  }

  async call(req: ProviderRequest): Promise<ProviderResponse> {
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages as Anthropic.MessageParam[],
          ...(req.tools?.length ? { tools: req.tools as Anthropic.Tool[], tool_choice: { type: "auto" } } : {}),
          output_config: {
            effort: req.effort,
            ...(req.outputSchema ? { format: zodOutputFormat(req.outputSchema as never) } : {}),
          },
        },
        { signal: req.signal },
      );
    } catch (err) {
      throw toLlmError(err);
    }

    const content: LlmContentBlock[] = [];
    for (const b of res.content) {
      if (b.type === "text") content.push({ type: "text", text: b.text });
      else if (b.type === "tool_use") content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
      // thinking blocks are kept only in assistantContent (echoed back unchanged)
    }

    const stop = res.stop_reason;
    return {
      model: res.model,
      content,
      assistantContent: res.content as unknown[],
      stopReason: stop === "end_turn" || stop === "tool_use" || stop === "max_tokens" || stop === "refusal" ? stop : "other",
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  }
}

/** Map SDK errors to our taxonomy, most specific first. Messages are generic on purpose. */
function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new LlmError("TIMEOUT", "LLM request timed out");
  if (err instanceof Anthropic.APIUserAbortError) return new LlmError("TIMEOUT", "LLM request aborted (deadline)");
  if (err instanceof Anthropic.APIConnectionError) return new LlmError("CONNECTION", "Could not reach the LLM provider");
  if (err instanceof Anthropic.RateLimitError) return new LlmError("RATE_LIMITED", "Provider rate limit", retryAfter(err.headers));
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new LlmError("AUTH", "LLM provider rejected credentials");
  }
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError) {
    return new LlmError("BAD_REQUEST", "LLM provider rejected the request");
  }
  if (err instanceof Anthropic.OverloadedError || err instanceof Anthropic.ServiceUnavailableError) {
    return new LlmError("OVERLOADED", "LLM provider overloaded", retryAfter(err.headers));
  }
  if (err instanceof Anthropic.InternalServerError) return new LlmError("SERVER_ERROR", "LLM provider error");
  if (err instanceof Anthropic.APIError) return new LlmError("UNKNOWN", `LLM provider error (${err.status ?? "?"})`);
  return new LlmError("UNKNOWN", "Unexpected LLM failure");
}

function retryAfter(headers: Headers | undefined): number | undefined {
  const v = headers?.get("retry-after");
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
