-- Lay-by: a sale whose goods are held (stock reserved at once) until the customer has paid in full.
-- Additive. Existing sales are untouched (layby_status stays NULL).
ALTER TABLE "sales" ADD COLUMN "layby_status" VARCHAR(20);
ALTER TABLE "sales" ADD COLUMN "layby_due_date" DATE;
ALTER TABLE "sales" ADD COLUMN "layby_collected_at" TIMESTAMPTZ(6);
ALTER TABLE "sales" ADD CONSTRAINT "sales_layby_status_valid" CHECK ("layby_status" IS NULL OR "layby_status" IN ('open','collected','cancelled')) NOT VALID;
CREATE INDEX "sales_layby_idx" ON "sales" ("business_id", "layby_status") WHERE "layby_status" IS NOT NULL;
