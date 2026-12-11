import { runMigrations } from '../src/db/run-migrations.js';

/**
 * Runs once before the whole test suite: brings the TEST database schema up to date,
 * so tests always run against the current migrations.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_OWNER_TEST;
  if (!url) throw new Error('DATABASE_URL_OWNER_TEST is not set');
  await runMigrations(url);
}
