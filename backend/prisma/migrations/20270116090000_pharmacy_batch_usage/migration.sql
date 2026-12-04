-- Which batches each sale took from, so a voided sale can put the goods back into the same batches. Additive.
CREATE TABLE "pharmacy_batch_usage" (
  "id" BIGSERIAL PRIMARY KEY,
  "sale_id" BIGINT NOT NULL REFERENCES "sales"("id"),
  "batch_id" BIGINT NOT NULL REFERENCES "pharmacy_batches"("id"),
  "used_quantity" NUMERIC(12,3) NOT NULL,
  "restored" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "pharmacy_batch_usage_qty_positive" CHECK ("used_quantity" > 0)
);
CREATE INDEX "pharmacy_batch_usage_sale_idx" ON "pharmacy_batch_usage"("sale_id");
