import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Db } from './client.js';

/** Who a database operation runs for. Built from the verified JWT (subtask 3.2). */
export interface TenantContext {
  /** The organization the request is scoped to. NULL only for a super_admin. */
  orgId: string | null;
  isSuperAdmin: boolean;
}

/** The transaction handle passed to the callback — use it (not `db`) for every query. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const tenantContextSchema = z
  .object({
    // z.guid(): any well-formed 8-4-4-4-12 hex UUID, the same set Postgres accepts.
    orgId: z.guid().nullable(),
    isSuperAdmin: z.boolean(),
  })
  .refine((ctx) => ctx.isSuperAdmin || ctx.orgId !== null, {
    message: 'orgId is required unless the caller is a super_admin',
    path: ['orgId'],
  });

/**
 * Runs `fn` inside a transaction scoped to one organization. Row-level security
 * (migration 0002) then limits every query in `fn` to that organization's rows.
 *
 * - The settings are transaction-local (`set_config(..., true)`): they disappear at
 *   COMMIT/ROLLBACK, so a pooled connection never carries one request's org into the next.
 * - Values are sent as query parameters, never concatenated into SQL.
 * - If `fn` throws, the whole transaction is rolled back.
 *
 * Rule: run queries inside `fn` one after another, NOT with Promise.all. A transaction is a
 * single connection, so parallel queries gain nothing and make failure handling confusing.
 */
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const parsed = tenantContextSchema.safeParse(ctx);
  if (!parsed.success) {
    // Messages only — never echo the rejected values back.
    throw new Error(
      `Invalid tenant context: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  const { orgId, isSuperAdmin } = parsed.data;

  return db.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT set_config('app.org_id', ${orgId ?? ''}, true),
             set_config('app.is_super_admin', ${isSuperAdmin ? 'on' : 'off'}, true)
    `);
    return fn(tx);
  });
}
