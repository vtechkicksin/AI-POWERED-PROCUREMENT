-- Tenant isolation for the supplier tables (helper defined in 0002_rls.sql).
-- Each table gets: ENABLE ROW LEVEL SECURITY + policy "tenant_isolation"
--   USING / WITH CHECK (org_id = app_current_org_id() OR app_is_super_admin())
-- The safety-net test in rls.test.ts fails if any table with org_id is left out.
SELECT app_enable_tenant_rls('suppliers');--> statement-breakpoint
SELECT app_enable_tenant_rls('supplier_contacts');--> statement-breakpoint
SELECT app_enable_tenant_rls('supplier_products');--> statement-breakpoint
SELECT app_enable_tenant_rls('supplier_deliveries');
