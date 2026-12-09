import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";

/**
 * Human-friendly sequential numbers per tenant, e.g. PR-2026-0042.
 * A transaction-scoped advisory lock serialises concurrent creators for the
 * same (org, prefix), so two requests can't mint the same number.
 */
export async function nextNumber(tx: Tx, orgId: string, prefix: "PR" | "PO", table: "purchase_requests" | "purchase_orders"): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${orgId}:${prefix}`}))`);
  const year = new Date().getUTCFullYear();
  const like = `${prefix}-${year}-%`;
  const res = await tx.execute<{ max: string | null }>(
    sql`SELECT max(number) AS max FROM ${sql.identifier(table)} WHERE organization_id = ${orgId} AND number LIKE ${like}`,
  );
  const last = res.rows[0]?.max;
  const seq = last ? Number(last.split("-")[2]) + 1 : 1;
  return `${prefix}-${year}-${String(seq).padStart(4, "0")}`;
}
