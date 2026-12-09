import { and, asc, count, desc, eq, gte, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { RISK_LEVELS, SUPPLIER_STATUSES } from "@procureiq/shared";
import type { Tx } from "../../db/client.js";
import { sequential } from "../../db/sequential.js";
import { purchaseOrders, quotations, supplierProducts, suppliers } from "../../db/schema.js";
import type { TenantContext } from "../../db/tenant.js";
import { notFound } from "../../core/errors.js";
import { offsetOf, PageQuery, type Page } from "../../core/pagination.js";
import { performanceIndex } from "../../domain/scoring.js";

export const SupplierFilter = PageQuery.extend({
  search: z.string().max(100).optional(),
  category: z.string().max(60).optional(),
  status: z.enum(SUPPLIER_STATUSES).optional(),
  riskLevel: z.enum(RISK_LEVELS).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  sort: z.enum(["name", "rating", "onTime", "recent"]).default("name"),
});

export const SupplierInput = z.object({
  code: z.string().min(1).max(30),
  name: z.string().min(1).max(160),
  contactName: z.string().max(120).nullish(),
  email: z.string().email().max(200).nullish(),
  phone: z.string().max(40).nullish(),
  address: z.string().max(300).nullish(),
  country: z.string().max(60).nullish(),
  categories: z.array(z.string().min(1).max(60)).max(20).default([]),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  rating: z.number().min(0).max(5).default(3),
  onTimeDeliveryRate: z.number().min(0).max(1).default(0.9),
  avgDelayDays: z.number().min(0).max(365).default(0),
  defectRate: z.number().min(0).max(1).default(0.01),
  riskLevel: z.enum(RISK_LEVELS).default("LOW"),
  status: z.enum(SUPPLIER_STATUSES).default("ACTIVE"),
  notes: z.string().max(2000).nullish(),
});
export const SupplierPatch = SupplierInput.partial();

export const ProductInput = z.object({
  name: z.string().min(1).max(160),
  sku: z.string().max(60).nullish(),
  unit: z.string().max(20).default("unit"),
  listPrice: z.string().regex(/^\d+(\.\d{1,2})?$/, "Decimal with up to 2 places").nullish(),
  leadTimeDays: z.number().int().min(0).max(365).nullish(),
});

export async function listSuppliers(tx: Tx, ctx: TenantContext, f: z.infer<typeof SupplierFilter>): Promise<Page<unknown>> {
  const where: SQL[] = [];
  if (ctx.orgId) where.push(eq(suppliers.organizationId, ctx.orgId));
  if (f.search) {
    const term = `%${f.search.replace(/[%_]/g, "\\$&")}%`;
    where.push(or(ilike(suppliers.name, term), ilike(suppliers.code, term), ilike(suppliers.email, term))!);
  }
  if (f.category) where.push(sql`${suppliers.categories} @> ${JSON.stringify([f.category])}::jsonb`);
  if (f.status) where.push(eq(suppliers.status, f.status));
  if (f.riskLevel) where.push(eq(suppliers.riskLevel, f.riskLevel));
  if (f.minRating !== undefined) where.push(gte(suppliers.rating, f.minRating));

  const order = {
    name: asc(suppliers.name),
    rating: desc(suppliers.rating),
    onTime: desc(suppliers.onTimeDeliveryRate),
    recent: desc(suppliers.createdAt),
  }[f.sort];

  const cond = where.length ? and(...where) : undefined;
  const [items, [{ total } = { total: 0 }]] = await sequential([
    tx.select().from(suppliers).where(cond).orderBy(order).limit(f.pageSize).offset(offsetOf(f)),
    tx.select({ total: count() }).from(suppliers).where(cond),
  ]);
  return {
    items: items.map((s) => ({ ...s, performanceIndex: performanceIndex(s) })),
    total,
    page: f.page,
    pageSize: f.pageSize,
  };
}

export async function getSupplier(tx: Tx, ctx: TenantContext, id: string) {
  const [s] = await tx
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, id), ctx.orgId ? eq(suppliers.organizationId, ctx.orgId) : undefined));
  if (!s) throw notFound("Supplier");

  const [products, recentQuotes, poStats] = await sequential([
    tx.select().from(supplierProducts).where(eq(supplierProducts.supplierId, id)).orderBy(asc(supplierProducts.name)),
    tx
      .select({
        id: quotations.id,
        purchaseRequestId: quotations.purchaseRequestId,
        quoteNumber: quotations.quoteNumber,
        status: quotations.status,
        grandTotal: quotations.grandTotal,
        currency: quotations.currency,
        deliveryDays: quotations.deliveryDays,
        createdAt: quotations.createdAt,
      })
      .from(quotations)
      .where(eq(quotations.supplierId, id))
      .orderBy(desc(quotations.createdAt))
      .limit(20),
    tx
      .select({ orders: count(), spend: sql<string>`coalesce(sum(${purchaseOrders.grandTotal}), 0)::text` })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.supplierId, id), inArray(purchaseOrders.status, ["APPROVED", "ISSUED"]))),
  ]);

  return {
    ...s,
    performanceIndex: performanceIndex(s),
    products,
    quotationHistory: recentQuotes,
    orderStats: poStats[0] ?? { orders: 0, spend: "0" },
  };
}

/** Side-by-side supplier profiles (independent of any specific purchase request). */
export async function compareSuppliers(tx: Tx, ctx: TenantContext, ids: string[]) {
  const rows = await tx
    .select()
    .from(suppliers)
    .where(and(inArray(suppliers.id, ids), ctx.orgId ? eq(suppliers.organizationId, ctx.orgId) : undefined));
  if (rows.length !== ids.length) throw notFound("One or more suppliers");

  const quoteStats = await tx
    .select({
      supplierId: quotations.supplierId,
      quotes: count(),
      avgDeliveryDays: sql<number | null>`avg(${quotations.deliveryDays})::float`,
      selected: sql<number>`count(*) filter (where ${quotations.status} = 'SELECTED')::int`,
    })
    .from(quotations)
    .where(inArray(quotations.supplierId, ids))
    .groupBy(quotations.supplierId);

  const byId = new Map(quoteStats.map((q) => [q.supplierId, q]));
  return rows
    .map((s) => {
      const q = byId.get(s.id);
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        status: s.status,
        country: s.country,
        categories: s.categories,
        paymentTermsDays: s.paymentTermsDays,
        rating: s.rating,
        onTimeDeliveryRate: s.onTimeDeliveryRate,
        avgDelayDays: s.avgDelayDays,
        defectRate: s.defectRate,
        riskLevel: s.riskLevel,
        performanceIndex: performanceIndex(s),
        quotesSubmitted: q?.quotes ?? 0,
        quotesWon: q?.selected ?? 0,
        winRate: q && q.quotes > 0 ? Math.round((q.selected / q.quotes) * 1000) / 1000 : null,
        avgQuotedDeliveryDays: q?.avgDeliveryDays ? Math.round(q.avgDeliveryDays * 10) / 10 : null,
      };
    })
    .sort((a, b) => b.performanceIndex - a.performanceIndex);
}
