import { drizzle } from 'drizzle-orm/node-postgres';
import { pool } from './pool.js';
import * as schema from './schema/index.js';

/** Typed query builder on top of the shared app_user pool (row-level security applies). */
export const db = drizzle(pool, { schema });
export type Db = typeof db;
