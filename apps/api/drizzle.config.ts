import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dbCredentials: {
    url: process.env.DATABASE_OWNER_URL ?? "postgres://procure_owner:owner_dev_password@localhost:5433/procureiq",
  },
  strict: true,
});
