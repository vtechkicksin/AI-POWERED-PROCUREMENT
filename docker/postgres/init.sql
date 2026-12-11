-- Runs once when the database volume is first created, as the owner role "procurement".
--
-- Two roles:
--   procurement : owner. Creates tables and runs migrations. Postgres does NOT apply
--                 row-level security to table owners, so the API must never use it.
--   app_user    : what the API connects as. Not an owner, so RLS always applies.

CREATE ROLE app_user LOGIN PASSWORD 'app_password';

-- A second database so automated tests never touch development data.
CREATE DATABASE procurement_test;

-- ---------- development database ----------
\connect procurement
CREATE EXTENSION IF NOT EXISTS vector;    -- pgvector: embedding column type + similarity search
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid() and hashing helpers
GRANT USAGE ON SCHEMA public TO app_user;
-- Tables/sequences created later by "procurement" (via migrations) become usable by app_user.
ALTER DEFAULT PRIVILEGES FOR ROLE procurement IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE procurement IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user;

-- ---------- test database (same setup) ----------
\connect procurement_test
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
GRANT USAGE ON SCHEMA public TO app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE procurement IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE procurement IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user;
