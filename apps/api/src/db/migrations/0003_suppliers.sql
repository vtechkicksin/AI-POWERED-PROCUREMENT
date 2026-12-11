CREATE TYPE "public"."payment_terms_type" AS ENUM('advance', 'cod', 'net');--> statement-breakpoint
CREATE TYPE "public"."product_unit" AS ENUM('each', 'kg', 'g', 't', 'm', 'm2', 'm3', 'l', 'box', 'set', 'hour');--> statement-breakpoint
CREATE TYPE "public"."supplier_status" AS ENUM('active', 'inactive', 'blocked');--> statement-breakpoint
CREATE TABLE "supplier_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"title" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"promised_date" date NOT NULL,
	"delivered_date" date,
	"quality_issue" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"category" text,
	"unit" "product_unit" DEFAULT 'each' NOT NULL,
	"unit_price" numeric(14, 2) NOT NULL,
	"lead_time_days" integer,
	"min_order_qty" numeric(14, 3) DEFAULT '1' NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_products_price_nonnegative" CHECK ("supplier_products"."unit_price" >= 0),
	CONSTRAINT "supplier_products_lead_time_nonnegative" CHECK ("supplier_products"."lead_time_days" >= 0),
	CONSTRAINT "supplier_products_moq_positive" CHECK ("supplier_products"."min_order_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"tax_id" text,
	"email" text,
	"phone" text,
	"website" text,
	"address_line" text,
	"city" text,
	"country" text,
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"payment_terms" "payment_terms_type" DEFAULT 'net' NOT NULL,
	"payment_terms_days" integer DEFAULT 30 NOT NULL,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"status" "supplier_status" DEFAULT 'active' NOT NULL,
	"internal_rating" smallint,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_id_org_uq" UNIQUE("id","org_id"),
	CONSTRAINT "suppliers_rating_range" CHECK ("suppliers"."internal_rating" BETWEEN 1 AND 5),
	CONSTRAINT "suppliers_currency_format" CHECK ("suppliers"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "suppliers_payment_terms_days" CHECK (("suppliers"."payment_terms" = 'net' AND "suppliers"."payment_terms_days" BETWEEN 1 AND 365)
          OR ("suppliers"."payment_terms" <> 'net' AND "suppliers"."payment_terms_days" = 0))
);
--> statement-breakpoint
ALTER TABLE "supplier_contacts" ADD CONSTRAINT "supplier_contacts_supplier_fk" FOREIGN KEY ("supplier_id","org_id") REFERENCES "public"."suppliers"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_deliveries" ADD CONSTRAINT "supplier_deliveries_supplier_fk" FOREIGN KEY ("supplier_id","org_id") REFERENCES "public"."suppliers"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_products" ADD CONSTRAINT "supplier_products_supplier_fk" FOREIGN KEY ("supplier_id","org_id") REFERENCES "public"."suppliers"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_contacts_supplier_idx" ON "supplier_contacts" USING btree ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_contacts_one_primary_uq" ON "supplier_contacts" USING btree ("supplier_id") WHERE "supplier_contacts"."is_primary";--> statement-breakpoint
CREATE INDEX "supplier_deliveries_supplier_promised_idx" ON "supplier_deliveries" USING btree ("supplier_id","promised_date");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_products_sku_uq" ON "supplier_products" USING btree ("supplier_id",lower("sku"));--> statement-breakpoint
CREATE INDEX "supplier_products_org_category_idx" ON "supplier_products" USING btree ("org_id","category");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_org_name_uq" ON "suppliers" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "suppliers_org_status_idx" ON "suppliers" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "suppliers_categories_idx" ON "suppliers" USING gin ("categories");