-- Lay-by, loyalty points and KRA eTIMS become licensable modules. Everyone who already has lay-by and loyalty keeps them. Additive.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims']::TEXT[]);

UPDATE "businesses" SET "modules" = ARRAY(SELECT DISTINCT m FROM unnest("modules" || ARRAY['layby','loyalty']::TEXT[]) AS m);

-- Price-list plans that already include purchasing (Business and above) also include them.
UPDATE "platform_plans" SET "modules" = ARRAY(SELECT DISTINCT m FROM unnest("modules" || ARRAY['layby','loyalty']::TEXT[]) AS m) WHERE 'purchasing' = ANY("modules");
