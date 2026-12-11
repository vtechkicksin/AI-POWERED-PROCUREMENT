import pg from 'pg';
import { config } from '../config.js';

/**
 * One shared connection pool for the whole API process.
 * Connects as app_user (see DATABASE_URL), so row-level security applies to every query.
 */
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5_000, // fail fast instead of hanging when the DB is down
});

// If the database drops an IDLE connection (restart, network blip), pg emits 'error' on the pool.
// Without a listener Node treats it as unhandled and crashes the whole API. The pool already
// discards the broken connection and opens a new one on the next query, so we only need to
// log it. (Only the error code/message — never query parameters.)
pool.on('error', (err) => {
  process.stderr.write(`[db] idle connection error: ${err.message}\n`);
});
