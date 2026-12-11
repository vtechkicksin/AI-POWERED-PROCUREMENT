import { sql } from 'drizzle-orm';
import { orgCounters } from '../db/schema/index.js';
import type { Tx } from '../db/tenant.js';

/** Counter name -> document number prefix. */
const PREFIXES = { purchase_request: 'PR' } as const;
export type CounterName = keyof typeof PREFIXES;

/**
 * Next document number for an organization, e.g. "PR-2026-0001". Restarts every year.
 *
 * Concurrency-safe in ONE statement: the first caller of the year inserts value 1; everyone
 * else hits ON CONFLICT and increments. The row lock makes parallel callers wait their turn,
 * so two requests can never get the same number.
 *
 * Call it inside the same transaction that saves the document: if that transaction rolls
 * back, the increment rolls back too, so numbers have no gaps.
 */
export async function nextNumber(tx: Tx, orgId: string, name: CounterName): Promise<string> {
  const [row] = await tx
    .insert(orgCounters)
    .values({ orgId, name, year: sql`extract(year from now())::int`, value: 1 })
    .onConflictDoUpdate({
      target: [orgCounters.orgId, orgCounters.name, orgCounters.year],
      set: { value: sql`${orgCounters.value} + 1` },
    })
    .returning({ year: orgCounters.year, value: orgCounters.value });
  return `${PREFIXES[name]}-${row!.year}-${String(row!.value).padStart(4, '0')}`;
}
