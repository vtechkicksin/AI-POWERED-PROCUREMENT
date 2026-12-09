import { z } from "zod";
import type { OrgSettings } from "../db/schema.js";

export const ScoringWeightsSchema = z
  .object({
    cost: z.number().min(0).max(1),
    delivery: z.number().min(0).max(1),
    availability: z.number().min(0).max(1),
    paymentTerms: z.number().min(0).max(1),
    performance: z.number().min(0).max(1),
    risk: z.number().min(0).max(1),
  })
  .refine((w) => Object.values(w).some((v) => v > 0), "At least one weight must be greater than 0");

export const DEFAULT_ORG_SETTINGS: OrgSettings = {
  scoringWeights: { cost: 0.35, delivery: 0.2, availability: 0.1, paymentTerms: 0.1, performance: 0.15, risk: 0.1 },
  approvalThreshold: 25_000,
  currency: "USD",
  minExtractionConfidence: 0.7,
  annualCostOfCapital: 0.08,
};

/** Tolerate older/partial settings blobs by filling defaults. */
export function resolveSettings(raw: Partial<OrgSettings> | null | undefined): OrgSettings {
  return {
    ...DEFAULT_ORG_SETTINGS,
    ...(raw ?? {}),
    scoringWeights: { ...DEFAULT_ORG_SETTINGS.scoringWeights, ...(raw?.scoringWeights ?? {}) },
  };
}
