-- Tenant isolation for purchase requests and the per-org counters (helper from 0002_rls.sql).
SELECT app_enable_tenant_rls('purchase_requests');--> statement-breakpoint
SELECT app_enable_tenant_rls('purchase_request_items');--> statement-breakpoint
SELECT app_enable_tenant_rls('purchase_request_events');--> statement-breakpoint
SELECT app_enable_tenant_rls('org_counters');
