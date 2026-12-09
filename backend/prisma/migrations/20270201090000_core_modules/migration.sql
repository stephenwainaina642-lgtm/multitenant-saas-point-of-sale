-- Expenses, shifts, branches, the M-PESA statement and staff accounts become modules the platform team can switch per client.
-- Every business that exists today keeps all five, so nothing disappears for anyone. Additive.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees']::TEXT[]);
UPDATE "businesses" b SET "modules" = b."modules" || ARRAY(
  SELECT m FROM unnest(ARRAY['expenses','shifts','branches','mpesa','employees']) AS m WHERE NOT (m = ANY (b."modules"))
);
