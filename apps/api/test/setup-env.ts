// Test environment: isolated test database, mock LLM, offline hash embeddings.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "postgres://procure_app:app_dev_password@localhost:5433/procureiq_test";
process.env.DATABASE_OWNER_URL ??= "postgres://procure_owner:owner_dev_password@localhost:5433/procureiq_test";
process.env.TEST_DATABASE_URL && (process.env.DATABASE_URL = process.env.TEST_DATABASE_URL);
process.env.TEST_DATABASE_OWNER_URL && (process.env.DATABASE_OWNER_URL = process.env.TEST_DATABASE_OWNER_URL);
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret";
process.env.AI_PROVIDER = "mock";
process.env.EMBEDDINGS_PROVIDER = "hash";
process.env.STORAGE_DIR ??= "./.cache/test-storage";
