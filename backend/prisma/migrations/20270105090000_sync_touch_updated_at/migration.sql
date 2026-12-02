-- Cloud sync, step 3. ADDITIVE ONLY: no table or column is changed, nothing is dropped.
-- The shop sender finds changed records by updated_at. Some code paths change a row (for example voiding a sale) without touching
-- updated_at, so those changes would never be sent. This trigger stamps updated_at whenever a row really changes, whatever changed it.
CREATE OR REPLACE FUNCTION nexa_touch_updated_at() RETURNS trigger AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sales_touch_updated_at BEFORE UPDATE ON "sales" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER products_touch_updated_at BEFORE UPDATE ON "products" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER customers_touch_updated_at BEFORE UPDATE ON "customers" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER categories_touch_updated_at BEFORE UPDATE ON "categories" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER branches_touch_updated_at BEFORE UPDATE ON "branches" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER expenses_touch_updated_at BEFORE UPDATE ON "expenses" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
CREATE TRIGGER branch_stock_touch_updated_at BEFORE UPDATE ON "branch_stock" FOR EACH ROW EXECUTE FUNCTION nexa_touch_updated_at();
