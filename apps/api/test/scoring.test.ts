import { describe, expect, it } from "vitest";
import { normalizeWeights, scoreQuotations, type ScoringCandidate, type ScoringOptions } from "../src/domain/scoring.js";

const base = (over: Partial<ScoringCandidate>): ScoringCandidate => ({
  quotationId: "q",
  supplierId: "s",
  supplierName: "Supplier",
  supplierStatus: "ACTIVE",
  currency: "USD",
  grandTotal: "10000.00",
  deliveryDays: 14,
  paymentTermsDays: 30,
  itemCoverage: 1,
  performance: { rating: 4, onTimeDeliveryRate: 0.9, defectRate: 0.01, avgDelayDays: 1 },
  riskLevel: "LOW",
  ...over,
});

const opts: ScoringOptions = {
  weights: { cost: 0.35, delivery: 0.2, availability: 0.1, paymentTerms: 0.1, performance: 0.15, risk: 0.1 },
  currency: "USD",
  annualCostOfCapital: 0.08,
  daysUntilNeeded: 30,
};

describe("supplier scoring", () => {
  it("normalises weights to sum to 1", () => {
    const w = normalizeWeights({ cost: 2, delivery: 1, availability: 1, paymentTerms: 0, performance: 0, risk: 0 });
    expect(w.cost).toBe(0.5);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });

  it("ranks the cheaper, equally good supplier first", () => {
    const r = scoreQuotations(
      [
        base({ quotationId: "a", supplierName: "Alpha", grandTotal: "12000.00" }),
        base({ quotationId: "b", supplierName: "Beta", grandTotal: "10000.00" }),
      ],
      opts,
    );
    expect(r.winner?.quotationId).toBe("b");
    expect(r.ranked.map((x) => x.rank)).toEqual([1, 2]);
  });

  it("is order-independent and deterministic", () => {
    const cands = [
      base({ quotationId: "a", supplierName: "Alpha", grandTotal: "9000.00", deliveryDays: 40 }),
      base({ quotationId: "b", supplierName: "Beta", grandTotal: "9500.00", deliveryDays: 10 }),
      base({ quotationId: "c", supplierName: "Gamma", grandTotal: "11000.00", riskLevel: "HIGH" }),
    ];
    const r1 = scoreQuotations(cands, opts);
    const r2 = scoreQuotations([...cands].reverse(), opts);
    expect(r1.ranked.map((x) => x.quotationId)).toEqual(r2.ranked.map((x) => x.quotationId));
    expect(r1.ranked.map((x) => x.score)).toEqual(r2.ranked.map((x) => x.score));
  });

  it("excludes blocked suppliers and wrong currency, with reasons", () => {
    const r = scoreQuotations(
      [
        base({ quotationId: "a", supplierName: "Blocked", supplierStatus: "BLOCKED", grandTotal: "1.00" }),
        base({ quotationId: "b", supplierName: "Euro", currency: "EUR" }),
        base({ quotationId: "c", supplierName: "Fine" }),
      ],
      opts,
    );
    expect(r.winner?.quotationId).toBe("c");
    expect(r.ranked.find((x) => x.quotationId === "a")?.exclusionReasons).toContain("Supplier is blocked");
    expect(r.ranked.find((x) => x.quotationId === "b")?.eligible).toBe(false);
  });

  it("penalises and flags missing delivery data instead of guessing", () => {
    const r = scoreQuotations(
      [base({ quotationId: "a", deliveryDays: null }), base({ quotationId: "b", supplierName: "B" })],
      opts,
    );
    const a = r.ranked.find((x) => x.quotationId === "a")!;
    expect(a.flags).toContain("Missing delivery timeline");
    expect(a.breakdown.find((b) => b.criterion === "delivery")?.normalized).toBe(0);
    expect(r.winner?.quotationId).toBe("b");
  });

  it("flags quotes that miss the needed-by date", () => {
    const r = scoreQuotations([base({ quotationId: "a", deliveryDays: 45 })], opts);
    expect(r.ranked[0]!.flags.some((f) => f.startsWith("Misses needed-by date"))).toBe(true);
  });

  it("changing weights changes the outcome (configurable recommendation)", () => {
    const cands = [
      base({ quotationId: "cheap", supplierName: "Cheap", grandTotal: "8000.00", deliveryDays: 30 }),
      base({ quotationId: "fast", supplierName: "Fast", grandTotal: "9000.00", deliveryDays: 5 }),
    ];
    const costHeavy = scoreQuotations(cands, { ...opts, daysUntilNeeded: null, weights: { cost: 1, delivery: 0, availability: 0, paymentTerms: 0, performance: 0, risk: 0 } });
    const speedHeavy = scoreQuotations(cands, { ...opts, daysUntilNeeded: null, weights: { cost: 0.1, delivery: 0.9, availability: 0, paymentTerms: 0, performance: 0, risk: 0 } });
    expect(costHeavy.winner?.quotationId).toBe("cheap");
    expect(speedHeavy.winner?.quotationId).toBe("fast");
  });

  it("injection flags are informational and never change the score", () => {
    const clean = scoreQuotations([base({ quotationId: "a" }), base({ quotationId: "b", supplierName: "B", grandTotal: "11000.00" })], opts);
    const flagged = scoreQuotations([base({ quotationId: "a", injectionFlagged: true }), base({ quotationId: "b", supplierName: "B", grandTotal: "11000.00" })], opts);
    expect(flagged.ranked.find((x) => x.quotationId === "a")!.score).toBe(clean.ranked.find((x) => x.quotationId === "a")!.score);
  });
});
