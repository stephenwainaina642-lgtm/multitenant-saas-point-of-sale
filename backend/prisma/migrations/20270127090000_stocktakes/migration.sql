-- Stock-take: count the shelves, review the differences, then approve to correct the stock. Additive only.
--  stocktakes:      one count session for one branch (open -> approved or cancelled).
--  stocktake_lines: what was counted for a product, with the system quantity at the moment of counting. Approval applies the
--                   difference (counted - system at counting), so sales made after the count are never wiped out.
CREATE TABLE "stocktakes" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "branch_id" BIGINT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'open',
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by" BIGINT,
    "approved_at" TIMESTAMPTZ(6),
    CONSTRAINT "stocktakes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stocktakes_status_valid" CHECK ("status" IN ('open','approved','cancelled')),
    CONSTRAINT "stocktakes_name_not_blank" CHECK (length(btrim("name")) > 0),
    CONSTRAINT "stocktakes_approved_complete" CHECK ("status" <> 'approved' OR "approved_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "stocktakes_public_id_key" ON "stocktakes"("public_id");
CREATE INDEX "stocktakes_business_idx" ON "stocktakes"("business_id", "status");
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "stocktake_lines" (
    "id" BIGSERIAL NOT NULL,
    "stocktake_id" BIGINT NOT NULL,
    "product_id" BIGINT NOT NULL,
    "expected_quantity" DECIMAL(12,3) NOT NULL,
    "counted_quantity" DECIMAL(12,3) NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stocktake_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stocktake_lines_counted_nonneg" CHECK ("counted_quantity" >= 0 AND "expected_quantity" >= 0)
);
CREATE UNIQUE INDEX "stocktake_lines_unique" ON "stocktake_lines"("stocktake_id", "product_id");
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_stocktake_id_fkey" FOREIGN KEY ("stocktake_id") REFERENCES "stocktakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
