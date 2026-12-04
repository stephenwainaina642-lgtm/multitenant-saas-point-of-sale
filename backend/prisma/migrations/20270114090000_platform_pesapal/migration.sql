-- nexaPOS's own Pesapal checkout for subscription payments: one row per checkout a business owner starts. Additive.
CREATE TABLE "platform_pesapal_requests" (
  "id"                 BIGSERIAL PRIMARY KEY,
  "public_id"          UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id"        BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "payment_id"         BIGINT NOT NULL REFERENCES "platform_payments"("id") ON DELETE CASCADE,
  "user_id"            BIGINT,
  "amount"             DECIMAL(12,2) NOT NULL CONSTRAINT "platform_pesapal_amount_positive" CHECK ("amount" > 0),
  "status"             VARCHAR(12) NOT NULL DEFAULT 'initiated' CONSTRAINT "platform_pesapal_status_valid" CHECK ("status" IN ('initiated','sent','paid','failed','review')),
  "merchant_reference" VARCHAR(50) NOT NULL,
  "order_tracking_id"  VARCHAR(100),
  "redirect_url"       VARCHAR(500),
  "confirmation_code"  VARCHAR(60),
  "paid_amount"        DECIMAL(12,2),
  "pay_method"         VARCHAR(60),
  "result_desc"        VARCHAR(200),
  "last_checked_at"    TIMESTAMPTZ(6),
  "created_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "platform_pesapal_public_id_key" ON "platform_pesapal_requests" ("public_id");
CREATE UNIQUE INDEX "platform_pesapal_reference_key" ON "platform_pesapal_requests" ("merchant_reference");
CREATE UNIQUE INDEX "platform_pesapal_tracking_key" ON "platform_pesapal_requests" ("order_tracking_id") WHERE "order_tracking_id" IS NOT NULL;
CREATE INDEX "platform_pesapal_business_idx" ON "platform_pesapal_requests" ("business_id", "created_at" DESC);
