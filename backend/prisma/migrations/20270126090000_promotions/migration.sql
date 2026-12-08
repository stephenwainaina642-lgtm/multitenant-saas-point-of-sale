-- Promotions for supermarkets and shops. Additive only; no existing table or row is changed.
--  multibuy: buy `min_quantity` for a bundle price `value` (e.g. 3 for KES 100); repeats for every full bundle, the rest at the normal price.
--  break:    from `min_quantity` upward the unit price is `value` (wholesale / bulk price).
--  percent:  `value` percent off the line from `min_quantity` upward.
CREATE TABLE "promotions" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "product_id" BIGINT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "min_quantity" DECIMAL(12,3) NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "starts_on" DATE,
    "ends_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promotions_kind_valid" CHECK ("kind" IN ('multibuy','break','percent')),
    CONSTRAINT "promotions_min_quantity_positive" CHECK ("min_quantity" > 0),
    CONSTRAINT "promotions_value_valid" CHECK ("value" >= 0 AND ("kind" <> 'percent' OR "value" <= 100)),
    CONSTRAINT "promotions_dates_valid" CHECK ("starts_on" IS NULL OR "ends_on" IS NULL OR "ends_on" >= "starts_on"),
    CONSTRAINT "promotions_name_not_blank" CHECK (length(btrim("name")) > 0)
);
CREATE UNIQUE INDEX "promotions_public_id_key" ON "promotions"("public_id");
CREATE INDEX "promotions_business_idx" ON "promotions"("business_id", "is_active");
CREATE INDEX "promotions_product_idx" ON "promotions"("product_id");
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
