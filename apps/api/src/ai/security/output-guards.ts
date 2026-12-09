/**
 * Output guards: deterministic checks applied to model output BEFORE it is
 * shown to users or stored. A failed guard never "fixes up" the text — the
 * caller discards the model's prose and uses a template built from verified
 * data instead, recording which guard fired.
 */
import { scanForInjection } from "./injection-scanner.js";

export interface GuardResult {
  ok: boolean;
  violations: string[];
}

const ok = (violations: string[]): GuardResult => ({ ok: violations.length === 0, violations });

// ------------------------------------------------------------------ recommendation

export interface RecommendationGuardInput {
  recommendedQuotationId: string | null;
  mentionedSupplierIds: string[];
  text: string; // all prose produced by the model, concatenated
  winnerQuotationId: string | null;
  candidates: Array<{ quotationId: string; supplierId: string; supplierName: string }>;
  /** Every number the model is allowed to state (totals, scores, days, percentages). */
  allowedNumbers: Array<string | number>;
}

export function guardRecommendation(input: RecommendationGuardInput): GuardResult {
  const v: string[] = [];

  // 1. The model must agree with the deterministic winner.
  if (input.recommendedQuotationId !== input.winnerQuotationId) {
    v.push(`recommended quotation ${input.recommendedQuotationId ?? "none"} differs from computed winner ${input.winnerQuotationId ?? "none"}`);
  }

  // 2. No fabricated suppliers.
  const known = new Set(input.candidates.map((c) => c.supplierId));
  for (const id of input.mentionedSupplierIds) if (!known.has(id)) v.push(`mentions unknown supplier id ${id}`);

  // 3. Prose must not endorse a non-winning supplier.
  const winner = input.candidates.find((c) => c.quotationId === input.winnerQuotationId);
  for (const c of input.candidates) {
    if (c.quotationId === winner?.quotationId) continue;
    for (const sentence of sentencesMentioning(input.text, c.supplierName)) {
      if (/\b(recommend(ed)?|best (choice|option|supplier)|should (select|choose|award)|we suggest)\b/i.test(sentence) && !/\bnot\b|\binstead\b|\bover\b/i.test(sentence)) {
        v.push(`prose endorses non-winning supplier "${c.supplierName}"`);
      }
    }
  }

  // 4. Numbers must be grounded in computed data (no invented prices/dates).
  v.push(...ungroundedNumbers(input.text, input.allowedNumbers).map((n) => `ungrounded number ${n}`));

  // 5. The model must not parrot injected instructions.
  if (scanForInjection(input.text).flagged) v.push("output contains instruction-like text copied from a document");

  return ok(v);
}

// ------------------------------------------------------------------ citations

export interface CitationGuardInput {
  citedChunkIds: string[];
  retrievedChunkIds: string[];
  requireCitation: boolean;
}

export function guardCitations(input: CitationGuardInput): GuardResult {
  const v: string[] = [];
  const allowed = new Set(input.retrievedChunkIds);
  for (const id of input.citedChunkIds) if (!allowed.has(id)) v.push(`cites chunk ${id} that was not retrieved for this request`);
  if (input.requireCitation && input.citedChunkIds.length === 0) v.push("answer has no supporting citation");
  return ok(v);
}

// ------------------------------------------------------------------ helpers

function sentencesMentioning(text: string, name: string): string[] {
  const needle = name.toLowerCase();
  return text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.toLowerCase().includes(needle));
}

/** Normalise "12,345.60" / "12345.6" / "$12,345.60" to a canonical numeric string. */
function canon(n: string | number): string {
  const num = typeof n === "number" ? n : Number(String(n).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(num) ? String(Math.round(num * 100) / 100) : String(n);
}

/**
 * Finds numbers in prose that don't appear in the allowed set. Small integers
 * (<= 10) are ignored: they're usually counts, ranks or list markers.
 * Percentages are compared on their numeric value.
 */
export function ungroundedNumbers(text: string, allowed: Array<string | number>): string[] {
  const allowedSet = new Set(allowed.map(canon));
  const found = text.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [];
  const bad = new Set<string>();
  for (const raw of found) {
    const c = canon(raw);
    const num = Number(c);
    if (Number.isInteger(num) && num <= 10) continue;
    if (/^(19|20)\d{2}$/.test(c)) continue; // years
    if (!allowedSet.has(c)) bad.add(raw);
  }
  return [...bad];
}
