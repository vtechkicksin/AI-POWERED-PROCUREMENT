import { randomUUID } from "node:crypto";
import { LlmError, type LlmErrorCode } from "./errors.js";
import type { LlmContentBlock, LlmProvider, ProviderRequest, ProviderResponse } from "./types.js";

/**
 * Deterministic stand-in for the LLM.
 *
 * Each agent registers a handler next to its own code (e.g. the extraction
 * agent's mock parses our synthetic quotation layout with rules). This keeps
 * the full pipeline — workflow, guards, validation, metering — exercisable in
 * tests, CI and offline demos without an API key, and it is honest: the mock
 * never "cheats" by reading data the real model wouldn't receive.
 *
 * Fault injection (`mockFaults`) lets tests drive retry, timeout and
 * model-fallback paths deterministically.
 */
export type MockReply =
  | { text: string }
  | { object: unknown }
  | { toolCalls: Array<{ name: string; input: unknown }>; text?: string };

export type MockHandler = (req: ProviderRequest) => MockReply | Promise<MockReply>;

const handlers = new Map<string, MockHandler>();

export function registerMockHandler(agent: string, handler: MockHandler): void {
  handlers.set(agent, handler);
}

interface Fault {
  code: LlmErrorCode | "INVALID_JSON";
  remaining: number;
  model?: string; // only fail for this model (e.g. primary), to exercise fallback
}
const faults = new Map<string, Fault[]>();

export const mockFaults = {
  /** Make the next `times` calls for `agent` fail with `code` (optionally only on one model). */
  inject(agent: string, code: Fault["code"], times = 1, model?: string) {
    faults.set(agent, [...(faults.get(agent) ?? []), { code, remaining: times, model }]);
  },
  clear() {
    faults.clear();
  },
};

/** ~4 characters per token: a common rough estimate, good enough for cost dashboards. */
const estimateTokens = (chars: number) => Math.max(1, Math.ceil(chars / 4));

export class MockProvider implements LlmProvider {
  readonly name = "mock";

  async call(req: ProviderRequest): Promise<ProviderResponse> {
    if (req.signal.aborted) throw new LlmError("TIMEOUT", "LLM request aborted (deadline)");

    const queue = faults.get(req.agent) ?? [];
    const fault = queue.find((f) => f.remaining > 0 && (!f.model || f.model === req.model));
    if (fault) {
      fault.remaining--;
      if (fault.code !== "INVALID_JSON") throw new LlmError(fault.code, `Injected mock fault: ${fault.code}`, fault.code === "RATE_LIMITED" ? 0 : undefined);
    }

    const handler = handlers.get(req.agent);
    if (!handler) throw new LlmError("BAD_REQUEST", `No mock handler registered for agent "${req.agent}"`);
    const reply = await handler(req);

    const content: LlmContentBlock[] = [];
    if ("toolCalls" in reply) {
      if (reply.text) content.push({ type: "text", text: reply.text });
      for (const c of reply.toolCalls) content.push({ type: "tool_use", id: `toolu_mock_${randomUUID().slice(0, 8)}`, name: c.name, input: c.input });
    } else if ("object" in reply) {
      content.push({ type: "text", text: fault?.code === "INVALID_JSON" ? "{ not valid json" : JSON.stringify(reply.object) });
    } else {
      content.push({ type: "text", text: reply.text });
    }

    const promptChars = req.system.length + JSON.stringify(req.messages).length + JSON.stringify(req.tools ?? []).length;
    const outputChars = JSON.stringify(content).length;
    return {
      model: "mock-claude",
      content,
      assistantContent: content,
      stopReason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { inputTokens: estimateTokens(promptChars), outputTokens: estimateTokens(outputChars) },
    };
  }
}
