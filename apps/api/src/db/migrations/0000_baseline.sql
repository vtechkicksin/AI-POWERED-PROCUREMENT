-- Baseline: database extensions the schema depends on.
-- docker/postgres/init.sql already creates them locally, but declaring them here makes the
-- migrations self-contained (e.g. a CI Postgres that never ran init.sql).
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pgcrypto;
