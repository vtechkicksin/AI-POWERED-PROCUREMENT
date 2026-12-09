/**
 * Await query builders one after another.
 *
 * A transaction owns a single pg connection, which can only run one query at
 * a time, so `Promise.all` inside `withTenant` is wrong (pg 9 will reject it).
 * Drizzle builders are lazy thenables — they only execute when awaited — so
 * awaiting them here in order gives truly sequential execution while keeping
 * the tuple-destructuring style at call sites.
 */
export async function sequential<T extends readonly unknown[]>(
  queries: readonly [...{ [K in keyof T]: PromiseLike<T[K]> }],
): Promise<T> {
  const results: unknown[] = [];
  for (const q of queries as readonly PromiseLike<unknown>[]) results.push(await q);
  return results as unknown as T;
}
