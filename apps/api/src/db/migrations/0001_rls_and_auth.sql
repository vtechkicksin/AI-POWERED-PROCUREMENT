-- =============================================================================
-- Tenant isolation with Row-Level Security (defence in depth).
--
-- Layer 1 (application): every service call carries a TenantContext and filters by
--          organization_id explicitly.
-- Layer 2 (database, this file): the runtime role `procure_app` can only see rows
--          whose organization_id equals the per-transaction setting `app.org_id`.
--          A forgotten WHERE clause therefore returns *zero* foreign rows instead of
--          leaking them. This includes kb_chunks, i.e. vector retrieval for RAG.
--
-- The API sets these with `SELECT set_config('app.org_id', $1, true)` at the start
-- of each transaction (see db/tenant.ts). `true` = local to the transaction, so a
-- pooled connection can never carry a tenant id over to the next request.
-- =============================================================================

CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_is_super_admin() RETURNS boolean
  LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.is_super_admin', true), '') = 'on' $$;
--> statement-breakpoint

-- Generic policy for every table that carries organization_id
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'suppliers', 'supplier_products',
    'purchase_requests', 'purchase_request_items',
    'documents', 'kb_chunks',
    'quotations', 'quotation_items',
    'workflow_runs', 'workflow_steps',
    'approvals', 'comments',
    'purchase_orders', 'purchase_order_items',
    'tool_invocations', 'ai_calls', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (organization_id = app_current_org() OR app_is_super_admin())
         WITH CHECK (organization_id = app_current_org() OR app_is_super_admin())',
      t);
  END LOOP;
END $$;
--> statement-breakpoint

-- organizations: a tenant sees only itself
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organizations
  USING (id = app_current_org() OR app_is_super_admin())
  WITH CHECK (id = app_current_org() OR app_is_super_admin());
--> statement-breakpoint

-- users: same-tenant users only (super admins have organization_id NULL and use the flag)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON users
  USING (organization_id = app_current_org() OR app_is_super_admin())
  WITH CHECK (organization_id = app_current_org() OR app_is_super_admin());
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Login happens *before* we know the tenant, so the app role cannot read `users`
-- directly. This narrow SECURITY DEFINER function returns exactly the columns
-- needed to verify a password for one email — nothing else is exposed.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auth_find_user_by_email(p_email text)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  email text,
  name text,
  role role,
  password_hash text,
  is_active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT u.id, u.organization_id, u.email, u.name, u.role, u.password_hash, u.is_active
  FROM users u
  WHERE lower(u.email) = lower(p_email)
  LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_find_user_by_email(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_find_user_by_email(text) TO procure_app;
--> statement-breakpoint

-- Tables created before default privileges existed (safety for re-runs)
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO procure_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO procure_app;
