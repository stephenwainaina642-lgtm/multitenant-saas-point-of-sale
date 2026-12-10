-- Customer price levels (Retail / Contractor / Wholesale ...) with a minimum-margin floor. New switchable module "pricelevels".
-- Additive: no customer has a level and no business has a floor until they are set.
CREATE TABLE "price_levels" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "name" VARCHAR(60) NOT NULL,
  "discount_percent" NUMERIC(5,2) NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "price_levels_percent_range" CHECK ("discount_percent" >= 0 AND "discount_percent" <= 100)
);
CREATE UNIQUE INDEX "price_levels_public_id_key" ON "price_levels"("public_id");
CREATE UNIQUE INDEX "price_levels_business_id_name_key" ON "price_levels"("business_id", "name");

CREATE TABLE "product_level_prices" (
  "level_id" BIGINT NOT NULL REFERENCES "price_levels"("id") ON DELETE CASCADE,
  "product_id" BIGINT NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "price" NUMERIC(12,2) NOT NULL,
  PRIMARY KEY ("level_id", "product_id"),
  CONSTRAINT "product_level_prices_price_nonneg" CHECK ("price" >= 0)
);
CREATE INDEX "product_level_prices_product_id_idx" ON "product_level_prices"("product_id");

ALTER TABLE "customers" ADD COLUMN "price_level_id" BIGINT REFERENCES "price_levels"("id") ON DELETE SET NULL;
CREATE INDEX "customers_price_level_id_idx" ON "customers"("price_level_id");

-- The lowest profit margin (percent on cost) a cashier may sell at. Empty = no floor.
ALTER TABLE "businesses" ADD COLUMN "min_margin_percent" NUMERIC(6,2);
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_min_margin_range" CHECK ("min_margin_percent" IS NULL OR ("min_margin_percent" >= 0 AND "min_margin_percent" <= 1000));

-- Managers may sell below the floor (existing starter Manager roles get the new permission).
UPDATE "roles" SET "permissions" = "permissions" || ARRAY['sales.below_margin']
 WHERE lower("name") = 'manager' AND NOT ('sales.below_margin' = ANY ("permissions"));

ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels']::TEXT[]);
