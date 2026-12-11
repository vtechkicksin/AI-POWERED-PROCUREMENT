import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url));

/**
 * Applies all pending migrations, in order, using the given OWNER connection string.
 *
 * Drizzle records each applied migration in the `drizzle.__drizzle_migrations` table, so
 * running this twice is safe: already-applied files are skipped. All pending migrations
 * run inside one transaction — if one fails, none of them are applied.
 *
 * Uses its own short-lived connection (not the API pool) because migrations need the
 * owner role, while the API runs as the restricted app_user role.
 */
export async function runMigrations(ownerUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end();
  }
}
