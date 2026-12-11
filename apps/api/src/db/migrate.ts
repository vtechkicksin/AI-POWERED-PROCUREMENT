// CLI: `npm run db:migrate` (dev database) or `npm run db:migrate:test` (test database).
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { runMigrations } from './run-migrations.js';

dotenv.config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });

const target = process.argv.includes('--test') ? 'test' : 'development';
const varName = target === 'test' ? 'DATABASE_URL_OWNER_TEST' : 'DATABASE_URL_OWNER';
const url = process.env[varName];

if (!url) {
  process.stderr.write(`${varName} is not set\n`);
  process.exit(1);
}

try {
  await runMigrations(url);
  process.stdout.write(`Migrations applied to the ${target} database.\n`);
} catch (err) {
  process.stderr.write(`Migration failed: ${(err as Error).message}\n`);
  process.exit(1);
}
