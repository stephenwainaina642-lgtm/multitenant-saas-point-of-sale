-- Expiry dates for shops and supermarkets. Additive only.
-- A row records one delivery's expiry date. What is still on the shelf from each delivery is worked out when read, assuming the
-- oldest stock is sold first (FEFO), from the branch's current stock. So sales, voids, stock-takes and transfers never need to
-- touch this table to keep it right.
CREATE TABLE "stock_batches" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "branch_id" BIGINT NOT NULL,
    "product_id" BIGINT NOT NULL,
    "batch_no" VARCHAR(100),
    "expiry_date" DATE NOT NULL,
    "received_quantity" DECIMAL(12,3) NOT NULL,
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_batches_qty_positive" CHECK ("received_quantity" > 0)
);
CREATE UNIQUE INDEX "stock_batches_public_id_key" ON "stock_batches"("public_id");
CREATE INDEX "stock_batches_lookup_idx" ON "stock_batches"("business_id", "branch_id", "product_id", "expiry_date");
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
