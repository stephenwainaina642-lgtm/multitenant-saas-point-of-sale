-- Supermarket pack: offers, stock-take and expiry dates, switched on per business by the platform team. Additive.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket']::TEXT[]);
