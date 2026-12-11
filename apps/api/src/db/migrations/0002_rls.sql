-- =============================================================================
-- Row-level security (RLS): tenant isolation enforced by Postgres itself.
--
-- How a request is scoped (done by the API's withTenant helper, subtask 2.4):
--   BEGIN;
--   SELECT set_config('app.org_id', '<org uuid>', true);        -- true = this transaction only
--   SELECT set_config('app.is_super_admin', 'on' | 'off', true);
--   ... queries ...
--   COMMIT;
--
-- Default deny: if app.org_id is not set, app_current_org_id() is NULL, and
-- "org_id = NULL" is never true -> every query sees 0 rows. A forgotten scope
-- hides data instead of leaking it.
--
-- Scope: RLS applies to app_user (the API's role). The owner role "procurement"
-- (migrations, seeders) owns the tables and is NOT subject to RLS — we deliberately
-- do not use FORCE ROW LEVEL SECURITY.
--
-- Trust model: these settings are set by the API from a verified JWT. RLS protects
-- against application bugs (a missing WHERE org_id = ...), which is the realistic
-- risk; the API never lets user input choose these values.
-- =============================================================================

-- ---------- helper functions --------------------------------------------------

-- Current request's organization, or NULL when not set (missing_ok = true).
CREATE OR REPLACE FUNCTION app_current_org_id() RETURNS uuid
  LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint

-- True only when the API marked this request as a super_admin's.
CREATE OR REPLACE FUNCTION app_is_super_admin() RETURNS boolean
  LANGUAGE sql STABLE
AS $$ SELECT COALESCE(current_setting('app.is_super_admin', true), '') = 'on' $$;
--> statement-breakpoint

-- Standard isolation for any tenant table that has an org_id column.
-- Future migrations call:  SELECT app_enable_tenant_rls('suppliers');
--   USING      -> which rows a query can SEE (select/update/delete)
--   WITH CHECK -> which rows a query can WRITE (insert/update): no writing into another org
CREATE OR REPLACE FUNCTION app_enable_tenant_rls(tbl regclass) RETURNS void
  LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s
       USING      (org_id = app_current_org_id() OR app_is_super_admin())
       WITH CHECK (org_id = app_current_org_id() OR app_is_super_admin())',
    tbl);
END;
$$;
--> statement-breakpoint
-- Only migrations (the owner) should call it.
REVOKE EXECUTE ON FUNCTION app_enable_tenant_rls(regclass) FROM PUBLIC;
--> statement-breakpoint

-- ---------- users: standard tenant isolation -----------------------------------
SELECT app_enable_tenant_rls('users');
--> statement-breakpoint

-- ---------- organizations: keyed by id, not org_id -----------------------------
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_select ON organizations FOR SELECT
  USING (id = app_current_org_id() OR app_is_super_admin());
--> statement-breakpoint
-- Only a super_admin can create or delete organizations.
CREATE POLICY org_insert ON organizations FOR INSERT
  WITH CHECK (app_is_super_admin());
--> statement-breakpoint
CREATE POLICY org_delete ON organizations FOR DELETE
  USING (app_is_super_admin());
--> statement-breakpoint
-- An org may update its own row (which roles may do so is decided by the API).
CREATE POLICY org_update ON organizations FOR UPDATE
  USING      (id = app_current_org_id() OR app_is_super_admin())
  WITH CHECK (id = app_current_org_id() OR app_is_super_admin());
--> statement-breakpoint

-- ---------- audit_log: read + append only --------------------------------------
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_select ON audit_log FOR SELECT
  USING (org_id = app_current_org_id() OR app_is_super_admin());
--> statement-breakpoint
-- Platform-level entries (org_id NULL) can only be written by a super_admin.
CREATE POLICY audit_insert ON audit_log FOR INSERT
  WITH CHECK (org_id = app_current_org_id() OR app_is_super_admin());
--> statement-breakpoint
-- History cannot be rewritten: no UPDATE/DELETE privilege at all (not just no policy).
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_user;
--> statement-breakpoint

-- ---------- login lookup: the ONE deliberate RLS bypass ------------------------
-- At login we only know the email, not the org, so RLS would hide the user.
-- SECURITY DEFINER runs this function with its owner's rights (bypassing RLS), but it
-- returns only ONE user, matched by exact (case-insensitive) email, and only the
-- columns login needs. app_user still cannot SELECT freely from users.
-- search_path is pinned so a caller can't trick it with a look-alike "users" object.
CREATE OR REPLACE FUNCTION auth_lookup_user(p_email text)
  RETURNS TABLE (id uuid, org_id uuid, role user_role, password_hash text, is_active boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.org_id, u.role, u.password_hash, u.is_active
  FROM users u
  WHERE lower(u.email) = lower(p_email)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION auth_lookup_user(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_lookup_user(text) TO app_user;
