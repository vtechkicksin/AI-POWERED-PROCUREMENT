/**
 * Supplier performance: deterministic maths over delivery counts. No database, no AI —
 * the same counts always give the same numbers, so it is unit-tested with exact values.
 * (The counts come from one SQL query in suppliers.service.ts.)
 */

/** Fixed on purpose (documented in the README). Quotation-scoring weights are per org (6.4). */
export const PERFORMANCE_RULES = {
  onTimeWeight: 0.7,
  qualityWeight: 0.3,
  /** Below this many completed deliveries there is no score: one lucky delivery isn't a 100. */
  minDelivered: 3,
} as const;

export interface DeliveryCounts {
  total: number; // every delivery in the period
  delivered: number; // delivered_date is set
  onTime: number; // delivered on or before the promised date
  late: number; // delivered after the promised date
  totalDaysLate: number; // sum of days late, over the late deliveries
  qualityIssues: number; // delivered with a quality issue
  overdue: number; // not delivered and the promised date has passed
}

export interface SupplierPerformance {
  periodMonths: number;
  deliveries: number;
  delivered: number;
  pending: number; // not delivered, not yet due
  overdue: number;
  /** on time / (delivered + overdue): an overdue delivery counts as late. */
  onTimeRate: number | null;
  /** Average days late over late deliveries only (0 when none were late). */
  avgDaysLate: number | null;
  qualityIssueRate: number | null;
  /** 0–100, or null when there isn't enough history. */
  score: number | null;
  sufficientData: boolean;
}

const round = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

/** a / b, or null when b is 0 (never divide by zero). */
const ratio = (a: number, b: number) => (b === 0 ? null : a / b);

export function computePerformance(c: DeliveryCounts, periodMonths: number): SupplierPerformance {
  const due = c.delivered + c.overdue;
  const onTimeRate = ratio(c.onTime, due);
  const qualityIssueRate = ratio(c.qualityIssues, c.delivered);
  const sufficientData = c.delivered >= PERFORMANCE_RULES.minDelivered;

  // Computed from the unrounded rates; only the result is rounded.
  const score =
    sufficientData && onTimeRate !== null && qualityIssueRate !== null
      ? round(
          100 *
            (PERFORMANCE_RULES.onTimeWeight * onTimeRate +
              PERFORMANCE_RULES.qualityWeight * (1 - qualityIssueRate)),
          1,
        )
      : null;

  return {
    periodMonths,
    deliveries: c.total,
    delivered: c.delivered,
    pending: c.total - c.delivered - c.overdue,
    overdue: c.overdue,
    onTimeRate: onTimeRate === null ? null : round(onTimeRate, 3),
    avgDaysLate: c.delivered === 0 ? null : c.late === 0 ? 0 : round(c.totalDaysLate / c.late, 1),
    qualityIssueRate: qualityIssueRate === null ? null : round(qualityIssueRate, 3),
    score,
    sufficientData,
  };
}
