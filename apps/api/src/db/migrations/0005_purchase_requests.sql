-- Moved to the top by hand: the composite foreign keys below need these UNIQUE constraints
-- to exist first (drizzle-kit generates them last).
ALTER TABLE "users" ADD CONSTRAINT "users_id_org_uq" UNIQUE("id","org_id");--> statement-breakpoint
ALTER TABLE "supplier_products" ADD CONSTRAINT "supplier_products_id_org_uq" UNIQUE("id","org_id");--> statement-breakpoint
CREATE TYPE "public"."priority" AS ENUM('low', 'normal', 'high', 'urgent');--> statement-breakpoint
CREATE TYPE "public"."purchase_request_status" AS ENUM('draft', 'submitted', 'in_review', 'approved', 'rejected', 'cancelled', 'ordered');--> statement-breakpoint
CREATE TABLE "org_counters" (
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"year" integer NOT NULL,
	"value" integer NOT NULL,
	CONSTRAINT "org_counters_pk" PRIMARY KEY("org_id","name","year"),
	CONSTRAINT "org_counters_value_positive" CHECK ("org_counters"."value" > 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_request_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_request_id" uuid NOT NULL,
	"from_status" "purchase_request_status",
	"to_status" "purchase_request_status" NOT NULL,
	"actor_user_id" uuid,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_request_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_request_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit" "product_unit" DEFAULT 'each' NOT NULL,
	"estimated_unit_price" numeric(14, 2) NOT NULL,
	"supplier_product_id" uuid,
	CONSTRAINT "purchase_request_items_line_uq" UNIQUE("purchase_request_id","line_no"),
	CONSTRAINT "purchase_request_items_line_positive" CHECK ("purchase_request_items"."line_no" > 0),
	CONSTRAINT "purchase_request_items_quantity_positive" CHECK ("purchase_request_items"."quantity" > 0),
	CONSTRAINT "purchase_request_items_price_nonnegative" CHECK ("purchase_request_items"."estimated_unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"number" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"justification" text,
	"department" text,
	"category" text,
	"priority" "priority" DEFAULT 'normal' NOT NULL,
	"needed_by" date,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"estimated_total" numeric(14, 2) DEFAULT '0' NOT NULL,
	"preferred_supplier_id" uuid,
	"status" "purchase_request_status" DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requests_id_org_uq" UNIQUE("id","org_id"),
	CONSTRAINT "purchase_requests_org_number_uq" UNIQUE("org_id","number"),
	CONSTRAINT "purchase_requests_number_format" CHECK ("purchase_requests"."number" ~ '^PR-[0-9]{4}-[0-9]{4,}$'),
	CONSTRAINT "purchase_requests_currency_format" CHECK ("purchase_requests"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "purchase_requests_total_nonnegative" CHECK ("purchase_requests"."estimated_total" >= 0)
);
--> statement-breakpoint
ALTER TABLE "org_counters" ADD CONSTRAINT "org_counters_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_events" ADD CONSTRAINT "purchase_request_events_request_fk" FOREIGN KEY ("purchase_request_id","org_id") REFERENCES "public"."purchase_requests"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_events" ADD CONSTRAINT "purchase_request_events_actor_fk" FOREIGN KEY ("actor_user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_items" ADD CONSTRAINT "purchase_request_items_request_fk" FOREIGN KEY ("purchase_request_id","org_id") REFERENCES "public"."purchase_requests"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_items" ADD CONSTRAINT "purchase_request_items_product_fk" FOREIGN KEY ("supplier_product_id","org_id") REFERENCES "public"."supplier_products"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_requester_fk" FOREIGN KEY ("requester_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_preferred_supplier_fk" FOREIGN KEY ("preferred_supplier_id","org_id") REFERENCES "public"."suppliers"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_request_events_request_idx" ON "purchase_request_events" USING btree ("purchase_request_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_requests_org_status_idx" ON "purchase_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "purchase_requests_org_requester_idx" ON "purchase_requests" USING btree ("org_id","requester_id");--> statement-breakpoint
CREATE INDEX "purchase_requests_org_created_idx" ON "purchase_requests" USING btree ("org_id","created_at" DESC NULLS LAST);
