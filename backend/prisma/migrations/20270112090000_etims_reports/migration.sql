-- KRA eTIMS X / Z / PLU reports. Each signed document keeps its figures (in cents); a Z report closes a period and is kept as a record. Additive.
ALTER TABLE "etims_receipts" ADD COLUMN "figures" JSONB;

CREATE TABLE "etims_z_reports" (
  "id"           BIGSERIAL PRIMARY KEY,
  "business_id"  BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "z_no"         INTEGER NOT NULL CONSTRAINT "etims_z_reports_no_positive" CHECK ("z_no" > 0),
  "period_start" TIMESTAMPTZ(6) NOT NULL,
  "period_end"   TIMESTAMPTZ(6) NOT NULL,
  "data"         JSONB NOT NULL,
  "created_by"   BIGINT,
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "etims_z_reports_period_valid" CHECK ("period_end" >= "period_start")
);
CREATE UNIQUE INDEX "etims_z_reports_no_key" ON "etims_z_reports" ("business_id", "z_no");
