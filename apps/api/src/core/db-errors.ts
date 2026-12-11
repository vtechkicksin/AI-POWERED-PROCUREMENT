/** The fields of a Postgres error we inspect (from the `pg` driver). */
interface PgError {
  code?: string;
  constraint?: string;
}

/** Drizzle wraps driver errors and keeps the original in `cause`. */
function pgErrorOf(err: unknown): PgError {
  const e = err as { cause?: unknown };
  return (e?.cause ?? err ?? {}) as PgError;
}

/** 23505 = unique_violation. Optionally require a specific constraint/index name. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pg = pgErrorOf(err);
  return pg.code === '23505' && (constraint === undefined || pg.constraint === constraint);
}
