-- Beauty pack: stylists with commission, services, appointments, client profiles.
CREATE TABLE stylists (
  id                          BIGSERIAL PRIMARY KEY,
  public_id                   UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id                 BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                        VARCHAR(120) NOT NULL,
  phone                       VARCHAR(40),
  service_commission_percent  NUMERIC(5,2) NOT NULL DEFAULT 40,
  product_commission_percent  NUMERIC(5,2) NOT NULL DEFAULT 10,
  is_active                   BOOLEAN NOT NULL DEFAULT true,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT stylists_service_commission_range CHECK (service_commission_percent BETWEEN 0 AND 100),
  CONSTRAINT stylists_product_commission_range CHECK (product_commission_percent BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX stylists_name_unique ON stylists (business_id, lower(name)) WHERE is_active;

CREATE TABLE beauty_services (
  product_id       BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  business_id      BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  CONSTRAINT beauty_services_duration_range CHECK (duration_minutes BETWEEN 5 AND 600)
);
CREATE INDEX beauty_services_business_idx ON beauty_services (business_id);

CREATE TABLE sale_stylists (
  sale_id     BIGINT PRIMARY KEY REFERENCES sales(id) ON DELETE CASCADE,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stylist_id  BIGINT NOT NULL REFERENCES stylists(id),
  tip         NUMERIC(12,2) NOT NULL DEFAULT 0,
  CONSTRAINT sale_stylists_tip_not_negative CHECK (tip >= 0)
);
CREATE INDEX sale_stylists_stylist_idx ON sale_stylists (stylist_id);

CREATE TABLE appointments (
  id               BIGSERIAL PRIMARY KEY,
  public_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id      BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id      BIGINT REFERENCES customers(id),
  client_name      VARCHAR(120) NOT NULL,
  client_phone     VARCHAR(40),
  stylist_id       BIGINT REFERENCES stylists(id),
  service_id       BIGINT REFERENCES products(id),
  starts_at        TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  status           VARCHAR(20) NOT NULL DEFAULT 'booked',
  notes            VARCHAR(300),
  created_by       BIGINT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT appointments_duration_range CHECK (duration_minutes BETWEEN 5 AND 600),
  CONSTRAINT appointments_status_valid CHECK (status IN ('booked', 'arrived', 'done', 'no_show', 'cancelled'))
);
CREATE INDEX appointments_day_idx ON appointments (business_id, starts_at);

CREATE TABLE client_profiles (
  customer_id  BIGINT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  business_id  BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  allergy_note VARCHAR(300),
  preferences  VARCHAR(500),
  birthday     DATE
);
CREATE INDEX client_profiles_business_idx ON client_profiles (business_id);

ALTER TABLE businesses DROP CONSTRAINT businesses_modules_known;
ALTER TABLE businesses ADD CONSTRAINT businesses_modules_known CHECK (modules <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels','units','liquor','hardware','beauty']::TEXT[]);
