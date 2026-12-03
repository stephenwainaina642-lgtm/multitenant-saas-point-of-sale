-- KRA eTIMS signing: one row per signed document (sale NS or credit note NC), plus the default KRA item class. Additive.
ALTER TABLE "etims_settings" ADD COLUMN "default_item_class" VARCHAR(10);

CREATE TABLE "etims_receipts" (
  "id"                BIGSERIAL PRIMARY KEY,
  "business_id"       BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "sale_id"           BIGINT NOT NULL REFERENCES "sales"("id") ON DELETE CASCADE,
  "kind"              VARCHAR(2) NOT NULL CONSTRAINT "etims_receipts_kind_valid" CHECK ("kind" IN ('NS','NC')),
  "invoice_no"        BIGINT NOT NULL CONSTRAINT "etims_receipts_invoice_positive" CHECK ("invoice_no" > 0),
  "status"            VARCHAR(10) NOT NULL DEFAULT 'pending' CONSTRAINT "etims_receipts_status_valid" CHECK ("status" IN ('pending','signed')),
  "attempts"          INTEGER NOT NULL DEFAULT 0,
  "last_error"        VARCHAR(300),
  "kra_rcpt_no"       BIGINT,
  "total_rcpt_no"     BIGINT,
  "internal_data"     VARCHAR(60),
  "receipt_signature" VARCHAR(60),
  "sdc_id"            VARCHAR(30),
  "sdc_datetime"      TIMESTAMPTZ(6),
  "signed_at"         TIMESTAMPTZ(6),
  "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "etims_receipts_signed_complete" CHECK ("status" <> 'signed' OR ("receipt_signature" IS NOT NULL AND "signed_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "etims_receipts_invoice_key" ON "etims_receipts" ("business_id", "invoice_no");
CREATE UNIQUE INDEX "etims_receipts_sale_kind_key" ON "etims_receipts" ("sale_id", "kind");
CREATE INDEX "etims_receipts_pending_idx" ON "etims_receipts" ("business_id", "status");
