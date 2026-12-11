-- Wines & spirits pack: alcohol items, age check recorded on the sale, selling hours and licence, and tots poured from an open bottle.
-- New switchable module "liquor". Additive: no product is flagged, no rule is on and no bottle is linked until the shop sets them.
ALTER TABLE "products" ADD COLUMN "is_alcohol" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "liquor_settings" (
  "business_id" BIGINT PRIMARY KEY REFERENCES "businesses"("id") ON DELETE CASCADE,
  "age_check" BOOLEAN NOT NULL DEFAULT true,
  "min_age" INTEGER NOT NULL DEFAULT 18,
  "licence_number" VARCHAR(60),
  "licence_expiry" DATE,
  "hours_mode" VARCHAR(10) NOT NULL DEFAULT 'off',
  "open_time" TIME NOT NULL DEFAULT '08:00',
  "close_time" TIME NOT NULL DEFAULT '23:00',
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "liquor_settings_min_age_range" CHECK ("min_age" BETWEEN 16 AND 30),
  CONSTRAINT "liquor_settings_hours_mode_valid" CHECK ("hours_mode" IN ('off', 'warn', 'block'))
);

-- Who confirmed the customer's age on which sale.
CREATE TABLE "sale_age_checks" (
  "sale_id" BIGINT PRIMARY KEY REFERENCES "sales"("id") ON DELETE CASCADE,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "confirmed_by" BIGINT REFERENCES "users"("id") ON DELETE SET NULL,
  "min_age" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "sale_age_checks_business_id_idx" ON "sale_age_checks"("business_id");

-- A bottle product and the tot product poured from it ("a 750 ml bottle holds 30 tots of 25 ml").
CREATE TABLE "tot_links" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "bottle_product_id" BIGINT NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "tot_product_id" BIGINT NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "tots_per_bottle" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tot_links_tots_range" CHECK ("tots_per_bottle" BETWEEN 2 AND 500),
  CONSTRAINT "tot_links_different_products" CHECK ("bottle_product_id" <> "tot_product_id")
);
CREATE UNIQUE INDEX "tot_links_public_id_key" ON "tot_links"("public_id");
CREATE UNIQUE INDEX "tot_links_bottle_product_id_key" ON "tot_links"("bottle_product_id");
CREATE UNIQUE INDEX "tot_links_tot_product_id_key" ON "tot_links"("tot_product_id");

-- Each time bottles are opened: the bottles taken from stock and the tots put on the counter.
CREATE TABLE "tot_openings" (
  "id" BIGSERIAL PRIMARY KEY,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "branch_id" BIGINT NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
  "link_id" BIGINT NOT NULL REFERENCES "tot_links"("id") ON DELETE CASCADE,
  "bottles" INTEGER NOT NULL,
  "tots" INTEGER NOT NULL,
  "created_by" BIGINT REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tot_openings_bottles_positive" CHECK ("bottles" > 0 AND "tots" > 0)
);
CREATE INDEX "tot_openings_link_id_idx" ON "tot_openings"("link_id");

-- Managers may sell outside the set hours (existing starter Manager roles get the new permission).
UPDATE "roles" SET "permissions" = "permissions" || ARRAY['liquor.override_hours']
 WHERE lower("name") = 'manager' AND NOT ('liquor.override_hours' = ANY ("permissions"));

ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels','units','liquor']::TEXT[]);
