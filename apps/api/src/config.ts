import { z } from "zod";

/**
 * Environment is parsed and validated once at boot. A missing or malformed
 * value fails fast with a readable message instead of surfacing later.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),

  DATABASE_URL: z.string().min(1),
  DATABASE_OWNER_URL: z.string().min(1),

  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 chars"),
  JWT_EXPIRES_IN: z.string().default("8h"),

  AI_PROVIDER: z.enum(["anthropic", "mock"]).default("mock"),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL_PRIMARY: z.string().default("claude-opus-5-5"),
  AI_MODEL_FALLBACK: z.string().default("claude-haiku-5-5"),
  AI_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(8).default(3),
  AI_ORG_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),

  EMBEDDINGS_PROVIDER: z.enum(["local", "hash"]).default("local"),

  STORAGE_DIR: z.string().default("./storage"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),

  WORKER_POLL_MS: z.coerce.number().int().positive().default(1000),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
});

export type AppConfig = z.infer<typeof EnvSchema>;

function load(): AppConfig {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.AI_PROVIDER === "anthropic" && !cfg.ANTHROPIC_API_KEY) {
    throw new Error("AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY (or set AI_PROVIDER=mock)");
  }
  return cfg;
}

export const config = load();
