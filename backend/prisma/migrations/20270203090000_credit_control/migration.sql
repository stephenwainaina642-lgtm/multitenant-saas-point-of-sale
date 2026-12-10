-- Credit control: payment terms per customer (due dates, ageing, statements). New switchable module "credit".
-- Additive: terms default to 0 days (due on the day of sale), nothing changes for existing customers.
ALTER TABLE "customers" ADD COLUMN "credit_terms_days" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "customers" ADD CONSTRAINT "customers_credit_terms_range" CHECK ("credit_terms_days" BETWEEN 0 AND 365);
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit']::TEXT[]);
