-- Customer loyalty points. ADDITIVE ONLY: new columns have safe defaults (loyalty is OFF until the owner turns it on) and one new table.
-- 1 point is earned per `loyalty_spend_per_point` shillings actually paid; 1 point is worth `loyalty_point_value` shillings off when redeemed.
ALTER TABLE "businesses"
  ADD COLUMN "loyalty_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "loyalty_spend_per_point" DECIMAL(12,2) NOT NULL DEFAULT 100,
  ADD COLUMN "loyalty_point_value" DECIMAL(12,2) NOT NULL DEFAULT 1;
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_loyalty_valid" CHECK ("loyalty_spend_per_point" > 0 AND "loyalty_point_value" > 0) NOT VALID;

ALTER TABLE "customers" ADD COLUMN "loyalty_points" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "customers" ADD CONSTRAINT "customers_loyalty_points_nonneg" CHECK ("loyalty_points" >= 0) NOT VALID;

ALTER TABLE "sales"
  ADD COLUMN "loyalty_earned" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "loyalty_redeemed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sales" ADD CONSTRAINT "sales_loyalty_nonneg" CHECK ("loyalty_earned" >= 0 AND "loyalty_redeemed" >= 0) NOT VALID;

-- Every change to a customer's points is written down, so a balance can always be explained.
CREATE TABLE "loyalty_events" (
    "id" BIGSERIAL NOT NULL,
    "business_id" BIGINT NOT NULL,
    "customer_id" BIGINT NOT NULL,
    "sale_id" BIGINT,
    "kind" VARCHAR(10) NOT NULL,
    "points" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "note" VARCHAR(200),
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "loyalty_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_events_business_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "loyalty_events_customer_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "loyalty_events_sale_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "loyalty_events_kind_valid" CHECK ("kind" IN ('earn','redeem','reverse','adjust')),
    CONSTRAINT "loyalty_events_points_nonzero" CHECK ("points" <> 0),
    CONSTRAINT "loyalty_events_balance_nonneg" CHECK ("balance_after" >= 0)
);
CREATE INDEX "loyalty_events_customer_idx" ON "loyalty_events"("business_id", "customer_id", "created_at" DESC);
