-- Credit notes: a numbered document issued when a sale is voided. Additive; old voided sales stay without one.
ALTER TABLE "sales" ADD COLUMN "credit_note_number" VARCHAR(30);
ALTER TABLE "sales" ADD COLUMN "credit_note_date" TIMESTAMPTZ(6);
ALTER TABLE "sales" ADD COLUMN "credit_note_reason" VARCHAR(500);
CREATE UNIQUE INDEX "sales_credit_note_number_key" ON "sales" ("business_id", "credit_note_number") WHERE "credit_note_number" IS NOT NULL;
