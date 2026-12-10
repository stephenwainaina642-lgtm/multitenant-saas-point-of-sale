-- Selling units: one stock item sold in several units (a bag, half a bag, a kilo). A unit is a linked product whose single
-- recipe line takes its parent's stock; "strict" makes that a hard stock check instead of the kitchen-style clamp.
-- New switchable module "units". Additive: nothing changes until a unit is created.
ALTER TABLE "recipe_items" ADD COLUMN "strict" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels','units']::TEXT[]);
