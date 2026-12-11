import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { defineConfig } from 'drizzle-kit';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

// drizzle-kit compares the TypeScript schema with previous migrations and writes new SQL files.
// It uses the OWNER connection (only needed for commands that talk to the DB, e.g. `studio`).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  dbCredentials: { url: process.env.DATABASE_URL_OWNER ?? '' },
  strict: true,
  verbose: true,
});
