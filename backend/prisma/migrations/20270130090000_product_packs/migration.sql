-- Cases and singles: a product can be sold as a pack (carton, dozen, bale) at its own price. The till adds the units to the cart and
-- the pack price applies like a multi-buy offer; stock always stays counted in single units. Additive only.
CREATE TABLE "product_packs" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "product_id" BIGINT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "unit_quantity" DECIMAL(12,3) NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "barcode" VARCHAR(100),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_packs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_packs_units_valid" CHECK ("unit_quantity" >= 2),
    CONSTRAINT "product_packs_price_nonneg" CHECK ("price" >= 0),
    CONSTRAINT "product_packs_name_not_blank" CHECK (length(btrim("name")) > 0)
);
CREATE UNIQUE INDEX "product_packs_public_id_key" ON "product_packs"("public_id");
CREATE UNIQUE INDEX "product_packs_barcode_key" ON "product_packs"("business_id", "barcode") WHERE "barcode" IS NOT NULL;
CREATE UNIQUE INDEX "product_packs_product_name_key" ON "product_packs"("product_id", lower("name"));
CREATE INDEX "product_packs_business_idx" ON "product_packs"("business_id", "is_active");
ALTER TABLE "product_packs" ADD CONSTRAINT "product_packs_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_packs" ADD CONSTRAINT "product_packs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
