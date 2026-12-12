-- Wines & spirits: returnable empties (crates and bottles) with a deposit. Part of the existing "liquor" module, so no new module.
-- Additive: nothing is created until the shop adds an empties type, and sales without empties are unchanged.
CREATE TABLE "empty_types" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "name" VARCHAR(120) NOT NULL,
  "deposit_amount" NUMERIC(12,2) NOT NULL DEFAULT 0,
  "stock_on_hand" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "empty_types_deposit_not_negative" CHECK ("deposit_amount" >= 0),
  CONSTRAINT "empty_types_stock_not_negative" CHECK ("stock_on_hand" >= 0)
);
CREATE UNIQUE INDEX "empty_types_public_id_key" ON "empty_types"("public_id");
CREATE UNIQUE INDEX "empty_types_business_name_key" ON "empty_types"("business_id", lower("name")) WHERE "is_active";

-- Every change to the empties held: customers bringing them back, the shop sending them to the distributor, and corrections.
CREATE TABLE "empty_movements" (
  "id" BIGSERIAL PRIMARY KEY,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "empty_type_id" BIGINT NOT NULL REFERENCES "empty_types"("id") ON DELETE CASCADE,
  "kind" VARCHAR(20) NOT NULL,
  "change" INTEGER NOT NULL,
  "deposit_amount" NUMERIC(12,2) NOT NULL DEFAULT 0,
  "sale_id" BIGINT REFERENCES "sales"("id") ON DELETE SET NULL,
  "note" VARCHAR(200),
  "created_by" BIGINT REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "empty_movements_kind_valid" CHECK ("kind" IN ('customer_return', 'supplier_return', 'adjustment')),
  CONSTRAINT "empty_movements_change_not_zero" CHECK ("change" <> 0)
);
CREATE INDEX "empty_movements_type_idx" ON "empty_movements"("empty_type_id", "created_at");
CREATE INDEX "empty_movements_business_idx" ON "empty_movements"("business_id");
