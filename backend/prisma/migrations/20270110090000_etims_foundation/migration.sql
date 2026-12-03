-- KRA eTIMS foundation: per-business connection settings and KRA item codes on products. Additive.
CREATE TABLE "etims_settings" (
  "business_id"     BIGINT PRIMARY KEY REFERENCES "businesses"("id") ON DELETE CASCADE,
  "enabled"         BOOLEAN NOT NULL DEFAULT FALSE,
  "mode"            VARCHAR(5) NOT NULL DEFAULT 'oscu' CONSTRAINT "etims_settings_mode_valid" CHECK ("mode" IN ('oscu','vscu')),
  "environment"     VARCHAR(10) NOT NULL DEFAULT 'sandbox' CONSTRAINT "etims_settings_environment_valid" CHECK ("environment" IN ('sandbox','live')),
  "vscu_url"        VARCHAR(200),
  "tin"             VARCHAR(11),
  "bhf_id"          VARCHAR(2) NOT NULL DEFAULT '00',
  "device_serial"   VARCHAR(100),
  "tax_map"         JSONB NOT NULL DEFAULT '{"standard":"B","zero_rated":"C","exempt":"A"}'::jsonb,
  "cmc_key_enc"     TEXT,
  "cmc_key_version" INTEGER,
  "sdc_id"          VARCHAR(30),
  "mrc_no"          VARCHAR(30),
  "taxpayer_name"   VARCHAR(100),
  "activated_at"    TIMESTAMPTZ(6),
  "last_error"      VARCHAR(300),
  "last_checked_at" TIMESTAMPTZ(6),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

ALTER TABLE "products" ADD COLUMN "kra_item_class_code" VARCHAR(10);
ALTER TABLE "products" ADD COLUMN "kra_item_code"       VARCHAR(20);
ALTER TABLE "products" ADD COLUMN "kra_pkg_unit"        VARCHAR(5);
ALTER TABLE "products" ADD COLUMN "kra_qty_unit"        VARCHAR(5);
ALTER TABLE "products" ADD COLUMN "kra_registered_at"   TIMESTAMPTZ(6);
CREATE UNIQUE INDEX "products_kra_item_code_key" ON "products" ("business_id", "kra_item_code") WHERE "kra_item_code" IS NOT NULL;

CREATE SEQUENCE "kra_item_code_seq";
