import type { ZodType } from "zod";

/** Provider-neutral content blocks (a subset of Anthropic's message format). */
export type LlmTextBlock = { type: "text"; text: string };
export type LlmToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type LlmToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type LlmContentBlock = LlmTextBlock | LlmToolUseBlock;

export type LlmMessage =
  | { role: "user"; content: string | Array<LlmTextBlock | LlmToolResultBlock> }
  /** Assistant content is echoed back verbatim (may include provider-specific blocks such as thinking). */
  | { role: "assistant"; content: unknown[] };

export interface LlmToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderRequest {
  agent: string;
  model: string;
  system: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  maxTokens: number;
  effort: Effort;
  /** When set, the provider must return a single JSON object conforming to it. */
  outputSchema?: ZodType;
  signal: AbortSignal;
}

export interface ProviderResponse {
  model: string;
  content: LlmContentBlock[];
  /** Raw assistant content to append to the conversation for multi-turn tool use. */
  assistantContent: unknown[];
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";
  usage: { inputTokens: number; outputTokens: number };
}

export interface LlmProvider {
  readonly name: string;
  call(req: ProviderRequest): Promise<ProviderResponse>;
}

/** Who is calling — used for rate limiting, metering and traces. */
export interface CallContext {
  orgId: string;
  agent: string;
  workflowRunId?: string | null;
  traceId?: string;
}
