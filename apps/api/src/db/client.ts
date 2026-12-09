import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

// numeric -> string (exact). We never let pg coerce money into JS floats.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);

export type Db = NodePgDatabase<typeof schema>;
/** A transaction handle has the same query surface as the db. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

let pool: pg.Pool | undefined;
let db: Db | undefined;

export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    pool = new pg.Pool({ connectionString: url, max: 10 });
  }
  return pool;
}

/** Raw db handle for the runtime (RLS-restricted) role. Prefer withTenant(). */
export function getDb(): Db {
  if (!db) db = drizzle(getPool(), { schema });
  return db;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  db = undefined;
}

export { schema };
