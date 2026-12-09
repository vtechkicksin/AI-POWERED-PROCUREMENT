import { describe, expect, it } from "vitest";
import {
  amountsAgree,
  computeLine,
  computeQuotationTotals,
  effectiveCostWithPaymentTerms,
  savings,
} from "../src/domain/pricing.js";

describe("pricing (deterministic decimal math)", () => {
  it("avoids binary floating point errors", () => {
    // 0.1 + 0.2 style traps: 3 x 0.1 must be exactly 0.30
    expect(computeLine({ quantity: 3, unitPrice: "0.1" }).total).toBe("0.30");
    expect(computeLine({ quantity: "1.005", unitPrice: "1" }).net).toBe("1.01"); // half-up, not banker's
  });

  it("computes line tax and totals", () => {
    expect(computeLine({ quantity: 10, unitPrice: "12.50", taxRate: "0.18" })).toEqual({
      net: "125.00",
      tax: "22.50",
      total: "147.50",
    });
  });

  it("applies per-line discount before tax", () => {
    expect(computeLine({ quantity: 2, unitPrice: "100", discount: "20", taxRate: "0.1" })).toEqual({
      net: "180.00",
      tax: "18.00",
      total: "198.00",
    });
  });

  it("aggregates a quotation with shipping and order discount", () => {
    const t = computeQuotationTotals({
      items: [
        { quantity: 100, unitPrice: "4.25", taxRate: "0.08" },
        { quantity: 3, unitPrice: "1999.99", taxRate: "0.08" },
      ],
      shippingCost: "150",
      discountTotal: "50",
    });
    expect(t.subtotal).toBe("6424.97");
    expect(t.taxTotal).toBe("514.00");
    expect(t.grandTotal).toBe("7038.97");
  });

  it("rejects invalid inputs", () => {
    expect(() => computeLine({ quantity: -1, unitPrice: 1 })).toThrow(RangeError);
    expect(() => computeLine({ quantity: 1, unitPrice: 1, taxRate: 18 })).toThrow(RangeError);
  });

  it("detects stated-vs-computed mismatches with a tight tolerance", () => {
    expect(amountsAgree("7038.97", "7038.97")).toBe(true);
    expect(amountsAgree("7038.98", "7038.97")).toBe(true); // rounding noise
    expect(amountsAgree("6500.00", "7038.97")).toBe(false); // a document that lies about its total
  });

  it("values longer payment terms using cost of capital", () => {
    expect(effectiveCostWithPaymentTerms("10000", 0, 0.08)).toBe("10000.00");
    expect(effectiveCostWithPaymentTerms("10000", 90, 0.08)).toBe("9806.56") // 10000 / (1 + 0.08*90/365) = 9806.555… half-up;
  });

  it("computes savings (negative when overspending)", () => {
    expect(savings("12000", "10200")).toEqual({ amount: "1800.00", percent: "15.00" });
    expect(savings("1000", "1100")).toEqual({ amount: "-100.00", percent: "-10.00" });
  });
});
