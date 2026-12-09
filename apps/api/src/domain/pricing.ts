/**
 * Deterministic financial calculations.
 *
 * Rule: the LLM never does arithmetic that ends up in a decision or a PO.
 * The extraction agent reports what the document *says*; this module computes
 * what the numbers *are*, and flags any disagreement between the two.
 *
 * All values are decimal strings in/out; internally decimal.js with
 * ROUND_HALF_UP to cents (the usual commercial rounding).
 */
import Decimal from "decimal.js";

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Num = string | number | Decimal;

const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const toMoneyString = (v: Num) => money(new D(v)).toFixed(2);

export interface LineInput {
  quantity: Num;
  unitPrice: Num;
  /** Fraction, e.g. 0.18 for 18%. */
  taxRate?: Num;
  /** Per-line discount amount (absolute). */
  discount?: Num;
}

export interface LineResult {
  net: string; // qty * unitPrice - discount
  tax: string;
  total: string; // net + tax
}

export function computeLine(line: LineInput): LineResult {
  const qty = new D(line.quantity);
  const price = new D(line.unitPrice);
  if (qty.isNegative() || price.isNegative()) throw new RangeError("quantity and unitPrice must be >= 0");
  const rate = new D(line.taxRate ?? 0);
  if (rate.isNegative() || rate.greaterThan(1)) throw new RangeError("taxRate must be a fraction between 0 and 1");
  const net = money(qty.times(price).minus(new D(line.discount ?? 0)));
  const tax = money(net.times(rate));
  return { net: net.toFixed(2), tax: tax.toFixed(2), total: net.plus(tax).toFixed(2) };
}

export interface QuoteTotalsInput {
  items: LineInput[];
  shippingCost?: Num;
  /** Order-level discount amount (absolute), applied after tax. */
  discountTotal?: Num;
}

export interface QuoteTotals {
  subtotal: string;
  taxTotal: string;
  shippingCost: string;
  discountTotal: string;
  grandTotal: string;
  lines: LineResult[];
}

export function computeQuotationTotals(input: QuoteTotalsInput): QuoteTotals {
  const lines = input.items.map(computeLine);
  const subtotal = lines.reduce((acc, l) => acc.plus(l.net), new D(0));
  const taxTotal = lines.reduce((acc, l) => acc.plus(l.tax), new D(0));
  const shipping = money(new D(input.shippingCost ?? 0));
  const discount = money(new D(input.discountTotal ?? 0));
  const grand = subtotal.plus(taxTotal).plus(shipping).minus(discount);
  return {
    subtotal: subtotal.toFixed(2),
    taxTotal: taxTotal.toFixed(2),
    shippingCost: shipping.toFixed(2),
    discountTotal: discount.toFixed(2),
    grandTotal: money(grand).toFixed(2),
    lines,
  };
}

/**
 * Compare a value printed on the document with our computed value.
 * Tolerance: max(1 cent, 0.1%) — absorbs per-line rounding differences only.
 */
export function amountsAgree(stated: Num, computed: Num): boolean {
  const s = new D(stated);
  const c = new D(computed);
  const tolerance = D.max(new D("0.01"), c.abs().times("0.001"));
  return s.minus(c).abs().lessThanOrEqualTo(tolerance);
}

/**
 * Present value of paying `amount` after `days` instead of today, given an
 * annual cost of capital. Longer payment terms => lower effective cost.
 * effective = amount / (1 + r * days/365)   (simple interest, standard for trade credit)
 */
export function effectiveCostWithPaymentTerms(amount: Num, days: number, annualRate: number): string {
  if (days <= 0 || annualRate <= 0) return toMoneyString(amount);
  const factor = new D(1).plus(new D(annualRate).times(days).dividedBy(365));
  return toMoneyString(new D(amount).dividedBy(factor));
}

/** Savings of the chosen quote vs a reference (budget or the highest/average quote). Never negative-clamped: overspend shows as negative. */
export function savings(reference: Num, chosen: Num): { amount: string; percent: string } {
  const ref = new D(reference);
  const amount = ref.minus(new D(chosen));
  const percent = ref.isZero() ? new D(0) : amount.dividedBy(ref).times(100);
  return { amount: money(amount).toFixed(2), percent: percent.toDecimalPlaces(2).toFixed(2) };
}

export function sumMoney(values: Num[]): string {
  return toMoneyString(values.reduce<Decimal>((acc, v) => acc.plus(new D(v)), new D(0)));
}

export function compareMoney(a: Num, b: Num): number {
  return new D(a).comparedTo(new D(b));
}
