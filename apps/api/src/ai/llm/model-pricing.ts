import Decimal from "decimal.js";

/** USD per 1M tokens (Anthropic first-party list prices). Used for cost estimates only. */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  // The mock provider is free, but we price it like Opus 5.5 so dashboards and
  // eval reports show realistic cost estimates for demo runs.
  "mock-claude": { input: 4, output: 20 },
  "mock-claude-fallback": { input: 0.1, output: 0.5 },
};

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): string {
  const p = PRICES[model];
  if (!p) return "0";
  return new Decimal(inputTokens)
    .times(p.input)
    .plus(new Decimal(outputTokens).times(p.output))
    .dividedBy(1_000_000)
    .toDecimalPlaces(6)
    .toFixed(6);
}

export const knownModel = (model: string) => model in PRICES;
