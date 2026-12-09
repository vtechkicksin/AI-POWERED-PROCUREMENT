/**
 * Deterministic, explainable multi-criteria supplier scoring.
 *
 * This is the ONLY place a supplier ranking is decided. The comparison agent
 * receives this output and may only *explain* it; output guards reject any
 * narrative that disagrees with `winner`.
 *
 * Every criterion is normalised to 0..1 (1 = best) and multiplied by the
 * org-configured weight (weights are re-normalised to sum to 1). Missing data
 * scores 0 for that criterion and raises a flag — it is never guessed.
 */
import Decimal from "decimal.js";
import type { RiskLevel } from "@procureiq/shared";
import type { ScoringWeights } from "../db/schema.js";
import { effectiveCostWithPaymentTerms } from "./pricing.js";

export type Criterion = keyof ScoringWeights;
export const CRITERIA: Criterion[] = ["cost", "delivery", "availability", "paymentTerms", "performance", "risk"];

export interface ScoringCandidate {
  quotationId: string;
  supplierId: string;
  supplierName: string;
  supplierStatus: "ACTIVE" | "INACTIVE" | "BLOCKED";
  currency: string;
  grandTotal: string; // deterministic total from pricing.ts
  deliveryDays: number | null;
  paymentTermsDays: number | null;
  /** Fraction of requested line items the quote covers in full (0..1). */
  itemCoverage: number;
  performance: { rating: number; onTimeDeliveryRate: number; defectRate: number; avgDelayDays: number };
  riskLevel: RiskLevel;
  /** Extraction / validation problems carried from the quotation (e.g. "stated total mismatch"). */
  validationIssues?: string[];
  /** Prompt-injection findings on the source document (informational, never affects score). */
  injectionFlagged?: boolean;
}

export interface ScoringOptions {
  weights: ScoringWeights;
  currency: string;
  annualCostOfCapital: number;
  /** Days until the PR's needed-by date; quotes slower than this are flagged and penalised. */
  daysUntilNeeded?: number | null;
}

export interface CriterionBreakdown {
  criterion: Criterion;
  raw: string | number | null;
  normalized: number; // 0..1
  weight: number; // normalised weight
  contribution: number; // normalized * weight
  note?: string;
}

export interface ScoredCandidate {
  quotationId: string;
  supplierId: string;
  supplierName: string;
  eligible: boolean;
  exclusionReasons: string[];
  score: number; // 0..100
  rank: number | null;
  grandTotal: string;
  effectiveCost: string;
  breakdown: CriterionBreakdown[];
  flags: string[];
}

export interface ScoringResult {
  weights: ScoringWeights; // normalised
  ranked: ScoredCandidate[];
  winner: ScoredCandidate | null;
  /** Gap between #1 and #2 in score points; a small margin is worth a human's attention. */
  margin: number | null;
}

const RISK_SCORE: Record<RiskLevel, number> = { LOW: 1, MEDIUM: 0.6, HIGH: 0.2 };
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function normalizeWeights(w: ScoringWeights): ScoringWeights {
  const total = CRITERIA.reduce((s, c) => s + Math.max(0, w[c]), 0);
  if (total <= 0) throw new RangeError("At least one scoring weight must be > 0");
  return Object.fromEntries(CRITERIA.map((c) => [c, round4(Math.max(0, w[c]) / total)])) as ScoringWeights;
}

export function performanceIndex(p: ScoringCandidate["performance"]): number {
  const rating = clamp01(p.rating / 5);
  const onTime = clamp01(p.onTimeDeliveryRate);
  const quality = clamp01(1 - p.defectRate * 10); // 10% defects => 0
  const delayPenalty = clamp01(p.avgDelayDays / 30); // 30+ days late on average => full penalty
  return round4(clamp01(0.35 * rating + 0.35 * onTime + 0.3 * quality - 0.2 * delayPenalty));
}

export function scoreQuotations(candidates: ScoringCandidate[], opts: ScoringOptions): ScoringResult {
  const weights = normalizeWeights(opts.weights);

  // 1) Eligibility (hard rules) — excluded candidates are still reported, with reasons.
  const evaluated = candidates.map((c) => {
    const reasons: string[] = [];
    if (c.supplierStatus === "BLOCKED") reasons.push("Supplier is blocked");
    if (c.supplierStatus === "INACTIVE") reasons.push("Supplier is inactive");
    if (c.currency !== opts.currency) reasons.push(`Quoted in ${c.currency}, expected ${opts.currency}`);
    if (!(new Decimal(c.grandTotal).greaterThan(0))) reasons.push("Quotation total is zero or missing");
    if (c.itemCoverage <= 0) reasons.push("Quotation covers none of the requested items");
    const effectiveCost = effectiveCostWithPaymentTerms(c.grandTotal, c.paymentTermsDays ?? 0, opts.annualCostOfCapital);
    return { c, reasons, effectiveCost };
  });

  const eligible = evaluated.filter((e) => e.reasons.length === 0);

  // 2) Reference points across eligible candidates
  const costs = eligible.map((e) => new Decimal(e.effectiveCost));
  const minCost = costs.length ? Decimal.min(...costs) : null;
  const deliveries = eligible.map((e) => e.c.deliveryDays).filter((d): d is number => d !== null && d > 0);
  const minDelivery = deliveries.length ? Math.min(...deliveries) : null;
  const terms = eligible.map((e) => e.c.paymentTermsDays ?? 0);
  const maxTerms = terms.length ? Math.max(...terms) : 0;

  const scored: ScoredCandidate[] = evaluated.map(({ c, reasons, effectiveCost }) => {
    const flags: string[] = [...(c.validationIssues ?? [])];
    if (c.injectionFlagged) flags.push("Source document contained instruction-like text (ignored by the AI)");
    const breakdown: CriterionBreakdown[] = [];
    const add = (criterion: Criterion, raw: CriterionBreakdown["raw"], normalized: number, note?: string) => {
      const n = round4(clamp01(normalized));
      breakdown.push({ criterion, raw, normalized: n, weight: weights[criterion], contribution: round4(n * weights[criterion]), note });
    };

    if (reasons.length === 0) {
      // cost: cheapest effective cost = 1, others proportionally lower
      add("cost", effectiveCost, minCost ? minCost.dividedBy(effectiveCost).toNumber() : 0,
        c.paymentTermsDays ? `Effective cost after ${c.paymentTermsDays}-day terms at ${opts.annualCostOfCapital * 100}% cost of capital` : undefined);

      // delivery
      if (c.deliveryDays === null || c.deliveryDays <= 0) {
        add("delivery", null, 0, "Delivery timeline missing from quotation");
        flags.push("Missing delivery timeline");
      } else {
        let n = minDelivery ? minDelivery / c.deliveryDays : 0;
        let note: string | undefined;
        if (opts.daysUntilNeeded != null && c.deliveryDays > opts.daysUntilNeeded) {
          n *= 0.5;
          note = `Misses needed-by date by ${c.deliveryDays - opts.daysUntilNeeded} day(s)`;
          flags.push(note);
        }
        add("delivery", c.deliveryDays, n, note);
      }

      // availability
      if (c.itemCoverage < 1) flags.push(`Covers ${Math.round(c.itemCoverage * 100)}% of requested items`);
      add("availability", c.itemCoverage, c.itemCoverage);

      // payment terms: longer is better for the buyer
      if (c.paymentTermsDays === null) flags.push("Payment terms missing");
      add("paymentTerms", c.paymentTermsDays, maxTerms > 0 ? (c.paymentTermsDays ?? 0) / maxTerms : 0);

      // historical performance
      add("performance", performanceIndex(c.performance), performanceIndex(c.performance));

      // risk
      if (c.riskLevel === "HIGH") flags.push("High supplier risk");
      add("risk", c.riskLevel, RISK_SCORE[c.riskLevel]);
    }

    const score = round4(breakdown.reduce((s, b) => s + b.contribution, 0) * 100);
    return {
      quotationId: c.quotationId,
      supplierId: c.supplierId,
      supplierName: c.supplierName,
      eligible: reasons.length === 0,
      exclusionReasons: reasons,
      score: Math.round(score * 100) / 100,
      rank: null,
      grandTotal: c.grandTotal,
      effectiveCost,
      breakdown,
      flags,
    };
  });

  // 3) Rank: score desc, then cheaper total, then name — fully deterministic.
  const ranked = [...scored].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    const byCost = new Decimal(a.grandTotal).comparedTo(new Decimal(b.grandTotal));
    if (byCost !== 0) return byCost;
    return a.supplierName.localeCompare(b.supplierName);
  });
  let r = 1;
  for (const s of ranked) if (s.eligible) s.rank = r++;

  const winner = ranked[0]?.eligible ? ranked[0] : null;
  const runnerUp = ranked[1]?.eligible ? ranked[1] : null;
  return {
    weights,
    ranked,
    winner,
    margin: winner && runnerUp ? Math.round((winner.score - runnerUp.score) * 100) / 100 : null,
  };
}
