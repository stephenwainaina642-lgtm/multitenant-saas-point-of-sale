-- Hardware pack: customer sites with their own credit limit, delivery notes, and stock locations.
CREATE TABLE customer_sites (
  id            BIGSERIAL PRIMARY KEY,
  public_id     UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id   BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id   BIGINT NOT NULL REFERENCES customers(id),
  name          VARCHAR(150) NOT NULL,
  address       VARCHAR(300),
  contact_name  VARCHAR(150),
  contact_phone VARCHAR(40),
  credit_limit  NUMERIC(12,2) NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT customer_sites_limit_not_negative CHECK (credit_limit >= 0)
);
CREATE UNIQUE INDEX customer_sites_name_unique ON customer_sites (customer_id, lower(name));
CREATE INDEX customer_sites_business_idx ON customer_sites (business_id);

CREATE TABLE sale_sites (
  sale_id     BIGINT PRIMARY KEY REFERENCES sales(id) ON DELETE CASCADE,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  site_id     BIGINT NOT NULL REFERENCES customer_sites(id)
);
CREATE INDEX sale_sites_site_idx ON sale_sites (site_id);

CREATE TABLE delivery_notes (
  id              BIGSERIAL PRIMARY KEY,
  public_id       UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id     BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sale_id         BIGINT NOT NULL REFERENCES sales(id),
  note_number     VARCHAR(30) NOT NULL,
  deliver_to      VARCHAR(300),
  driver          VARCHAR(150),
  vehicle         VARCHAR(60),
  delivery_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  delivered_at    TIMESTAMPTZ,
  received_by     VARCHAR(150),
  created_by      BIGINT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT delivery_notes_charge_not_negative CHECK (delivery_charge >= 0),
  CONSTRAINT delivery_notes_status_valid CHECK (status IN ('pending', 'delivered')),
  CONSTRAINT delivery_notes_number_unique UNIQUE (business_id, note_number)
);
CREATE INDEX delivery_notes_sale_idx ON delivery_notes (sale_id);

CREATE TABLE product_locations (
  product_id  BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  location    VARCHAR(60) NOT NULL
);
CREATE INDEX product_locations_business_idx ON product_locations (business_id);

ALTER TABLE businesses DROP CONSTRAINT businesses_modules_known;
ALTER TABLE businesses ADD CONSTRAINT businesses_modules_known CHECK (modules <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll','supermarket','expenses','shifts','branches','mpesa','employees','credit','pricelevels','units','liquor','hardware']::TEXT[]);
