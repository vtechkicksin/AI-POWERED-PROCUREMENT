import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { defineConfig } from 'vitest/config';

// Read the root .env so we can find the TEST database URL.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const testDatabaseUrl = process.env.DATABASE_URL_TEST;
if (!testDatabaseUrl) {
  throw new Error('DATABASE_URL_TEST is not set — refusing to run tests (would hit the dev DB).');
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Runs once before all tests: applies migrations to the test database.
    globalSetup: ['./test/global-setup.ts'],
    // Applied before any test file imports the app, so config.ts sees these values.
    // DATABASE_URL is swapped for the test database: tests never touch development data.
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
    },
    // Test files share one database, so run them one after another, not in parallel.
    fileParallelism: false,
    // Longer than the pool's 5s connection timeout, so a down DB fails with a clear error.
    testTimeout: 10_000,
  },
});
