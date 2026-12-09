-- Runs once when the postgres container is first initialised.
-- procure_owner (POSTGRES_USER) owns the schema and runs migrations.
-- procure_app is the least-privileged runtime role used by API + worker:
--   * not a superuser, not the table owner, no BYPASSRLS
--   => Row-Level Security policies are always enforced for it.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'procure_app') THEN
    CREATE ROLE procure_app LOGIN PASSWORD 'app_dev_password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT CONNECT ON DATABASE procureiq TO procure_app;
GRANT USAGE ON SCHEMA public TO procure_app;

-- Every table/sequence the owner creates later is usable (DML only) by the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE procure_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO procure_app;
ALTER DEFAULT PRIVILEGES FOR ROLE procure_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO procure_app;

-- A separate database for the automated test-suite.
CREATE DATABASE procureiq_test OWNER procure_owner;
\connect procureiq_test
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
GRANT CONNECT ON DATABASE procureiq_test TO procure_app;
GRANT USAGE ON SCHEMA public TO procure_app;
ALTER DEFAULT PRIVILEGES FOR ROLE procure_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO procure_app;
ALTER DEFAULT PRIVILEGES FOR ROLE procure_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO procure_app;
