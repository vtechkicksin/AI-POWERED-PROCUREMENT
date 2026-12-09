import { sql } from "drizzle-orm";
import type { Role } from "@procureiq/shared";
import { getDb, type Tx } from "./client.js";

/**
 * Who is acting, and on behalf of which tenant. Derived ONLY from the verified
 * JWT (or, in the worker, from the job row) — never from request bodies or from
 * LLM tool arguments.
 */
export interface TenantContext {
  orgId: string | null; // null only for SUPER_ADMIN acting platform-wide
  userId: string | null; // null for system/worker actions
  role: Role | "SYSTEM";
}

/**
 * Run `fn` inside a transaction scoped to one tenant.
 *
 * set_config(..., true) is transaction-local, so the setting disappears at
 * COMMIT/ROLLBACK and can't bleed into the next request on a pooled connection.
 * RLS policies (migration 0001) read these settings.
 */
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.org_id', ${ctx.orgId ?? ""}, true),
                 set_config('app.user_id', ${ctx.userId ?? ""}, true),
                 set_config('app.is_super_admin', ${ctx.role === "SUPER_ADMIN" ? "on" : "off"}, true)`,
    );
    return fn(tx);
  });
}

export function systemContext(orgId: string): TenantContext {
  return { orgId, userId: null, role: "SYSTEM" };
}
