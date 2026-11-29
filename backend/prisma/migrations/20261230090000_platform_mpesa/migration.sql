-- Additive: M-Pesa STK requests for nexaPOS's own subscription payments, and an audit trail that can name "the system".
-- The audit column only becomes nullable (existing rows keep their admin); nothing is dropped or rewritten.

ALTER TABLE "platform_audit_logs" ALTER COLUMN "admin_id" DROP NOT NULL;

CREATE TABLE "platform_mpesa_requests" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "payment_id" BIGINT NOT NULL,
    "user_id" BIGINT,
    "phone" VARCHAR(15) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'initiated',
    "checkout_request_id" VARCHAR(100),
    "merchant_request_id" VARCHAR(100),
    "callback_token_hash" CHAR(64) NOT NULL,
    "callback_receipt" VARCHAR(40),
    "callback_amount" DECIMAL(12,2),
    "result_code" INTEGER,
    "result_desc" VARCHAR(200),
    "last_checked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_mpesa_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_mpesa_requests_status_valid" CHECK ("status" IN ('initiated','sent','paid','failed','review')),
    CONSTRAINT "platform_mpesa_requests_amount_positive" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "platform_mpesa_requests_public_id_key" ON "platform_mpesa_requests"("public_id");
CREATE UNIQUE INDEX "platform_mpesa_requests_callback_token_hash_key" ON "platform_mpesa_requests"("callback_token_hash");
CREATE UNIQUE INDEX "platform_mpesa_requests_checkout_key" ON "platform_mpesa_requests"("checkout_request_id") WHERE "checkout_request_id" IS NOT NULL;
CREATE INDEX "platform_mpesa_requests_business_idx" ON "platform_mpesa_requests"("business_id", "created_at" DESC);
