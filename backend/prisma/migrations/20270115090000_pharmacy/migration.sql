-- Pharmacy becomes a licensable module: drug details, batches with expiry, and a dispensing register. Additive.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy']::TEXT[]);

CREATE TABLE "pharmacy_items" (
  "product_id" BIGINT PRIMARY KEY REFERENCES "products"("id"),
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id"),
  "generic_name" VARCHAR(255),
  "strength" VARCHAR(100),
  "dosage_form" VARCHAR(100),
  "requires_prescription" BOOLEAN NOT NULL DEFAULT false,
  "controlled" BOOLEAN NOT NULL DEFAULT false,
  "sha_code" VARCHAR(60),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "pharmacy_items_controlled_needs_rx" CHECK (NOT "controlled" OR "requires_prescription")
);
CREATE INDEX "pharmacy_items_business_idx" ON "pharmacy_items"("business_id");

CREATE TABLE "pharmacy_batches" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id"),
  "product_id" BIGINT NOT NULL REFERENCES "products"("id"),
  "batch_no" VARCHAR(100) NOT NULL,
  "expiry_date" DATE NOT NULL,
  "received_quantity" NUMERIC(12,3) NOT NULL,
  "remaining_quantity" NUMERIC(12,3) NOT NULL,
  "supplier" VARCHAR(255),
  "created_by" BIGINT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "pharmacy_batches_qty_valid" CHECK ("received_quantity" > 0 AND "remaining_quantity" >= 0 AND "remaining_quantity" <= "received_quantity"),
  CONSTRAINT "pharmacy_batches_batch_not_blank" CHECK (length(btrim("batch_no")) > 0),
  CONSTRAINT "pharmacy_batches_unique" UNIQUE ("product_id", "batch_no")
);
CREATE INDEX "pharmacy_batches_fefo_idx" ON "pharmacy_batches"("business_id", "product_id", "expiry_date");

CREATE TABLE "pharmacy_dispensing" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id"),
  "sale_id" BIGINT REFERENCES "sales"("id"),
  "product_id" BIGINT NOT NULL REFERENCES "products"("id"),
  "quantity" NUMERIC(12,3) NOT NULL,
  "batch_no" VARCHAR(100),
  "patient_name" VARCHAR(255),
  "patient_id_no" VARCHAR(60),
  "sha_member_no" VARCHAR(60),
  "prescriber" VARCHAR(255),
  "prescriber_reg_no" VARCHAR(60),
  "prescription_ref" VARCHAR(100),
  "created_by" BIGINT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "pharmacy_dispensing_qty_positive" CHECK ("quantity" > 0)
);
CREATE INDEX "pharmacy_dispensing_business_idx" ON "pharmacy_dispensing"("business_id", "created_at");
CREATE INDEX "pharmacy_dispensing_sale_idx" ON "pharmacy_dispensing"("sale_id");
