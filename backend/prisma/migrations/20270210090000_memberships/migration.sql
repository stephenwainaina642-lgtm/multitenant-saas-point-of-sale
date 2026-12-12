-- Memberships & passes for gyms, salons, spas and clubs: monthly plans and visit packs, sold at the till, checked in at the door.
-- New switchable module "memberships". Additive: nothing exists until a plan is created.
CREATE TABLE membership_plans (
  id BIGSERIAL PRIMARY KEY,
  public_id UUID NOT NULL DEFAULT gen_random_uuid(),
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  duration_days INTEGER,
  visits INTEGER,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT membership_plans_has_limit CHECK (duration_days IS NOT NULL OR visits IS NOT NULL),
  CONSTRAINT membership_plans_days_range CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 3650),
  CONSTRAINT membership_plans_visits_range CHECK (visits IS NULL OR visits BETWEEN 1 AND 1000)
);
CREATE UNIQUE INDEX membership_plans_public_id_key ON membership_plans (public_id);
CREATE UNIQUE INDEX membership_plans_product_key ON membership_plans (product_id);
CREATE INDEX membership_plans_business_idx ON membership_plans (business_id);

CREATE TABLE memberships (
  id BIGSERIAL PRIMARY KEY,
  public_id UUID NOT NULL DEFAULT gen_random_uuid(),
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  plan_id BIGINT NOT NULL REFERENCES membership_plans(id) ON DELETE CASCADE,
  sale_id BIGINT REFERENCES sales(id) ON DELETE SET NULL,
  starts_on DATE NOT NULL,
  expires_on DATE,
  visits_left INTEGER,
  status VARCHAR(12) NOT NULL DEFAULT 'active',
  frozen_on DATE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT memberships_status_valid CHECK (status IN ('active', 'frozen', 'cancelled')),
  CONSTRAINT memberships_visits_not_negative CHECK (visits_left IS NULL OR visits_left >= 0)
);
CREATE UNIQUE INDEX memberships_public_id_key ON memberships (public_id);
CREATE INDEX memberships_business_status_idx ON memberships (business_id, status, expires_on);
CREATE INDEX memberships_customer_idx ON memberships (customer_id);
CREATE INDEX memberships_sale_idx ON memberships (sale_id);

CREATE TABLE membership_checkins (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  membership_id BIGINT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  customer_id BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX membership_checkins_business_time_idx ON membership_checkins (business_id, created_at);
CREATE INDEX membership_checkins_customer_idx ON membership_checkins (customer_id, created_at);

ALTER TABLE businesses DROP CONSTRAINT businesses_modules_known;
ALTER TABLE businesses ADD CONSTRAINT businesses_modules_known CHECK (modules <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels','units','liquor','hardware','beauty','memberships']::TEXT[]);
