-- SHA claims: the part of a pharmacy sale that SHA will pay, tracked until SHA pays or rejects it. Additive.
CREATE TABLE "pharmacy_claims" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id"),
  "sale_id" BIGINT NOT NULL UNIQUE REFERENCES "sales"("id"),
  "sha_member_no" VARCHAR(60) NOT NULL,
  "amount" NUMERIC(12,2) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
  "claim_ref" VARCHAR(100),
  "paid_amount" NUMERIC(12,2),
  "note" VARCHAR(500),
  "submitted_at" TIMESTAMPTZ(6),
  "settled_at" TIMESTAMPTZ(6),
  "created_by" BIGINT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "pharmacy_claims_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "pharmacy_claims_status_valid" CHECK ("status" IN ('pending','submitted','paid','rejected','cancelled')),
  CONSTRAINT "pharmacy_claims_paid_complete" CHECK ("status" <> 'paid' OR ("paid_amount" IS NOT NULL AND "paid_amount" >= 0 AND "settled_at" IS NOT NULL))
);
CREATE INDEX "pharmacy_claims_business_status_idx" ON "pharmacy_claims"("business_id", "status", "created_at");
