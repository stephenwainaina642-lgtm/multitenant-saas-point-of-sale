-- Supplier returns: goods sent back to a supplier (damaged, expired, wrong item). Additive only.
-- Creating a return takes the stock out of the branch and, unless told otherwise, reduces what the shop owes that supplier
-- (never below zero: any value above the balance is shown as a credit the supplier still owes the shop).
CREATE TABLE "supplier_returns" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "branch_id" BIGINT NOT NULL,
    "supplier_id" BIGINT NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "total_value" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "credited" BOOLEAN NOT NULL DEFAULT true,
    "credit_applied" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_returns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_returns_reason_valid" CHECK ("reason" IN ('damaged','expired','wrong_item','other'))
);
CREATE UNIQUE INDEX "supplier_returns_public_id_key" ON "supplier_returns"("public_id");
CREATE INDEX "supplier_returns_lookup_idx" ON "supplier_returns"("business_id", "branch_id", "created_at");
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "supplier_return_items" (
    "id" BIGSERIAL NOT NULL,
    "return_id" BIGINT NOT NULL,
    "product_id" BIGINT NOT NULL,
    "returned_quantity" DECIMAL(12,3) NOT NULL,
    "unit_cost" DECIMAL(12,2) NOT NULL,
    CONSTRAINT "supplier_return_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_return_items_qty_positive" CHECK ("returned_quantity" > 0 AND "unit_cost" >= 0)
);
CREATE INDEX "supplier_return_items_return_idx" ON "supplier_return_items"("return_id");
ALTER TABLE "supplier_return_items" ADD CONSTRAINT "supplier_return_items_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "supplier_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_return_items" ADD CONSTRAINT "supplier_return_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
