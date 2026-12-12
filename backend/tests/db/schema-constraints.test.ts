import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData, withRollback } from "../support/db.js";

const EXPECTED_TABLES = [
  "appointments", "assistant_keys", "assistant_usage", "audit_logs", "beauty_services", "branch_stock", "branches", "business_invites", "business_users", "businesses", "categories", "client_profiles", "customer_sites", "customers", "delivery_notes", "dining_tables", "document_sequences", "employee_invites", "empty_movements", "empty_types", "etims_receipts", "etims_settings", "etims_z_reports", "expenses", "hotel_reservations",
  "hotel_stay_sales", "hotel_stays", "integration_audit_logs", "integration_connections", "integration_events", "integration_secrets", "inventory_movements", "invoice_items", "invoices", "liquor_settings", "loyalty_events", "membership_checkins", "membership_plans", "memberships", "menu_addons", "mpesa_c2b_payments", "mpesa_payment_requests", "offline_stock_shortfalls", "password_reset_tokens", "payments", "payroll_employees", "payroll_items", "payroll_runs", "payroll_settings", "pesapal_payment_requests", "pharmacy_batch_usage", "pharmacy_batches", "pharmacy_claims", "pharmacy_dispensing", "pharmacy_items", "platform_admins", "platform_audit_logs", "platform_job_runs", "platform_licence_events", "platform_licences", "platform_message_templates", "platform_mpesa_requests", "platform_payments", "platform_pesapal_requests", "platform_plans", "platform_quote_counters", "platform_quote_items", "platform_quote_services", "platform_quote_settings", "platform_quotes", "platform_reminders", "platform_service_jobs", "platform_subscription_events", "platform_subscriptions", "platform_ticket_messages", "platform_tickets", "price_levels", "product_level_prices", "product_locations", "product_packs", "products",
  "promotions", "purchase_items", "purchases", "quotation_items", "quotations", "recipe_items", "refunds", "register_shifts", "roles", "sale_age_checks", "sale_ingredient_usage",
  "sale_items", "sale_sites", "sale_stylists", "sales", "stock_batches", "stock_transfer_items", "stock_transfers", "stocktake_lines", "stocktakes", "stylists", "supplier_payments", "supplier_return_items", "supplier_returns", "suppliers", "sync_differences", "sync_links", "sync_state", "table_order_items", "table_orders", "tax_rates", "tot_links", "tot_openings", "user_two_factor", "users",
];

// Tables that must carry business_id (directly business-owned).
const TENANT_TABLES = [
  "audit_logs", "business_users", "categories", "customers", "document_sequences", "expenses",
  "inventory_movements", "invoices", "payments", "products", "purchases", "register_shifts",
  "quotations", "sales", "suppliers", "integration_audit_logs", "integration_connections", "integration_events", "integration_secrets", "mpesa_c2b_payments", "mpesa_payment_requests", "offline_stock_shortfalls", "pesapal_payment_requests", "branches", "branch_stock", "stock_transfers", "dining_tables", "table_orders", "table_order_items", "hotel_stays", "recipe_items", "promotions",
];

describe("migrations and schema", () => {
  beforeAll(resetData);

  it("all migrations applied to an empty database produce the expected tables", async () => {
    const rows = await query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname='public' order by 1`
    );
    expect(rows.map((r) => r.tablename)).toEqual(EXPECTED_TABLES);
  });

  it("every directly business-owned table has a NOT NULL business_id", async () => {
    for (const table of TENANT_TABLES) {
      const [col] = await query(
        `select is_nullable from information_schema.columns
          where table_name = $1 and column_name = 'business_id'`,
        [table]
      );
      expect(col, `${table}.business_id`).toBeTruthy();
      expect(col!.is_nullable, `${table}.business_id nullable`).toBe("NO");
    }
  });

  it("money columns are numeric(12,2) and quantities numeric(12,3)", async () => {
    const cols = await query<{ table_name: string; column_name: string; numeric_precision: number; numeric_scale: number }>(
      `select table_name, column_name, numeric_precision, numeric_scale
         from information_schema.columns
        where table_schema='public' and data_type='numeric'
          and column_name not in ('vat_rate', 'tax_rate', 'rate', 'service_charge_rate', 'catering_levy_rate', 'default_vat_rate', 'discount_percent', 'min_margin_percent', 'service_commission_percent', 'product_commission_percent')   -- percentages: numeric(5,2), checked below`
    );
    expect(cols.length).toBeGreaterThan(30);
    for (const c of cols) {
      const isQty = /(^|_)quantity$|minimum_stock|quantity_short/.test(c.column_name);
      expect(c.numeric_precision, `${c.table_name}.${c.column_name}`).toBe(12);
      expect(c.numeric_scale, `${c.table_name}.${c.column_name}`).toBe(isQty ? 3 : 2);
    }
  });

  it("the VAT rate is a percentage numeric(5,2)", async () => {
    const [c] = await query<{ numeric_precision: number; numeric_scale: number }>(
      `select numeric_precision, numeric_scale from information_schema.columns
        where table_name = 'businesses' and column_name = 'vat_rate'`
    );
    expect([c!.numeric_precision, c!.numeric_scale]).toEqual([5, 2]);
  });

  it("every foreign key is enforced", async () => {
    await withRollback(async (c) => {
      await expect(
        c.query(`insert into products(business_id, name) values (999999, 'orphan')`)
      ).rejects.toMatchObject({ code: "23503" });
    });
  });
});

describe("unique constraints", () => {
  const seedBusiness = async (c: { query: (s: string, p?: unknown[]) => Promise<any> }) => {
    const b = await c.query(`insert into businesses(name) values ('T') returning id`);
    return b.rows[0].id as string;
  };

  it("user email is unique", async () => {
    await withRollback(async (c) => {
      await c.query(`insert into users(name,email,password_hash) values ('a','dup@x','h')`);
      await expect(c.query(`insert into users(name,email,password_hash) values ('b','dup@x','h')`)).rejects.toMatchObject({ code: "23505" });
    });
  });

  it("product sku and barcode are unique per business", async () => {
    await withRollback(async (c) => {
      const b = await seedBusiness(c);
      await c.query(`insert into products(business_id,name,sku,barcode) values ($1,'p1','S1','B1')`, [b]);
      await c.query("savepoint s1");
      await expect(c.query(`insert into products(business_id,name,sku) values ($1,'p2','S1')`, [b])).rejects.toMatchObject({ code: "23505" });
      await c.query("rollback to savepoint s1");
      await expect(c.query(`insert into products(business_id,name,barcode) values ($1,'p3','B1')`, [b])).rejects.toMatchObject({ code: "23505" });
    });
  });

  it("receipt number is unique per business, and a membership is unique per (business, user)", async () => {
    await withRollback(async (c) => {
      const b = await seedBusiness(c);
      await c.query(`insert into sales(business_id, receipt_number) values ($1,'R1')`, [b]);
      await c.query("savepoint s1");
      await expect(c.query(`insert into sales(business_id, receipt_number) values ($1,'R1')`, [b])).rejects.toMatchObject({ code: "23505" });
      await c.query("rollback to savepoint s1");
      const u = (await c.query(`insert into users(name,email,password_hash) values ('u','u@x','h') returning id`)).rows[0].id;
      const r = (await c.query(`insert into roles(name,business_id) values ('owner',$1) returning id`, [b])).rows[0].id;
      await c.query(`insert into business_users(business_id,user_id,role_id) values ($1,$2,$3)`, [b, u, r]);
      await expect(c.query(`insert into business_users(business_id,user_id,role_id) values ($1,$2,$3)`, [b, u, r])).rejects.toMatchObject({ code: "23505" });
    });
  });
});

// The database itself refuses bad data, independent of application code.
describe("database-level safety nets", () => {
  it("negative stock is rejected by a CHECK constraint", async () => {
    await withRollback(async (c) => {
      const b = (await c.query(`insert into businesses(name) values ('T') returning id`)).rows[0].id;
      await expect(
        c.query(`insert into products(business_id,name,stock_quantity) values ($1,'neg',-5)`, [b])
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("negative or zero payment amounts are rejected by a CHECK constraint", async () => {
    await withRollback(async (c) => {
      const b = (await c.query(`insert into businesses(name) values ('T') returning id`)).rows[0].id;
      const s = (await c.query(`insert into sales(business_id,receipt_number) values ($1,'R') returning id`, [b])).rows[0].id;
      await expect(
        c.query(`insert into payments(business_id,sale_id,amount,method) values ($1,$2,-100,'cash')`, [b, s])
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("a sale cannot reference a customer from another business", async () => {
    await withRollback(async (c) => {
      const a = (await c.query(`insert into businesses(name) values ('A') returning id`)).rows[0].id;
      const b = (await c.query(`insert into businesses(name) values ('B') returning id`)).rows[0].id;
      const cust = (await c.query(`insert into customers(business_id,name) values ($1,'c') returning id`, [a])).rows[0].id;
      await expect(
        c.query(`insert into sales(business_id,customer_id,receipt_number) values ($1,$2,'X')`, [b, cust])
      ).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("Cross-business") });
    });
  });

  it("a payment cannot belong to a different business than its sale", async () => {
    await withRollback(async (c) => {
      const a = (await c.query(`insert into businesses(name) values ('A') returning id`)).rows[0].id;
      const b = (await c.query(`insert into businesses(name) values ('B') returning id`)).rows[0].id;
      const sale = (await c.query(`insert into sales(business_id,receipt_number) values ($1,'R') returning id`, [a])).rows[0].id;
      await expect(
        c.query(`insert into payments(business_id,sale_id,amount,method) values ($1,$2,10,'cash')`, [b, sale])
      ).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("Cross-business") });
    });
  });

  it("two global (NULL-business) roles cannot share a name", async () => {
    await withRollback(async (c) => {
      await c.query(`insert into roles(name,business_id) values ('owner',null)`);
      await expect(c.query(`insert into roles(name,business_id) values ('owner',null)`)).rejects.toMatchObject({ code: "23505" });
    });
  });
});

describe("more integrity rules", () => {
  it("sale and sale-item rows cannot use another business's product", async () => {
    await withRollback(async (c) => {
      const a = (await c.query(`insert into businesses(name) values ('A') returning id`)).rows[0].id;
      const b = (await c.query(`insert into businesses(name) values ('B') returning id`)).rows[0].id;
      const prod = (await c.query(`insert into products(business_id,name) values ($1,'p') returning id`, [a])).rows[0].id;
      const sale = (await c.query(`insert into sales(business_id,receipt_number) values ($1,'R') returning id`, [b])).rows[0].id;
      await expect(
        c.query(`insert into sale_items(sale_id,product_id,quantity,unit_price,total) values ($1,$2,1,1,1)`, [sale, prod])
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("inconsistent sale money (balance_due != total - amount_paid, or overpaid) is rejected", async () => {
    await withRollback(async (c) => {
      const b = (await c.query(`insert into businesses(name) values ('A') returning id`)).rows[0].id;
      await c.query("savepoint s1");
      await expect(
        c.query(`insert into sales(business_id,receipt_number,total,amount_paid,balance_due) values ($1,'R1',100,40,10)`, [b])
      ).rejects.toMatchObject({ code: "23514" });
      await c.query("rollback to savepoint s1");
      await expect(
        c.query(`insert into sales(business_id,receipt_number,total,amount_paid,balance_due) values ($1,'R2',100,150,-50)`, [b])
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("an unknown inventory movement type is rejected", async () => {
    await withRollback(async (c) => {
      const b = (await c.query(`insert into businesses(name) values ('A') returning id`)).rows[0].id;
      const p = (await c.query(`insert into products(business_id,name) values ($1,'p') returning id`, [b])).rows[0].id;
      await expect(
        c.query(`insert into inventory_movements(business_id,product_id,type,quantity) values ($1,$2,'TELEPORT',1)`, [b, p])
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("the new CHECK constraints are NOT VALID, so existing rows are never scanned or rejected", async () => {
    const rows = await query<{ conname: string; convalidated: boolean }>(
      `select conname, convalidated from pg_constraint
        where contype = 'c' and connamespace = 'public'::regnamespace
          and conname not in ('refunds_amount_positive','supplier_returns_reason_valid','customers_credit_terms_range','empty_types_deposit_not_negative','empty_types_stock_not_negative','empty_movements_kind_valid','empty_movements_change_not_zero','membership_plans_has_limit','membership_plans_days_range','membership_plans_visits_range','memberships_status_valid','memberships_visits_not_negative','liquor_settings_min_age_range','liquor_settings_hours_mode_valid','tot_links_tots_range','tot_links_different_products','tot_openings_bottles_positive','customer_sites_limit_not_negative','delivery_notes_charge_not_negative','delivery_notes_status_valid','stylists_service_commission_range','stylists_product_commission_range','beauty_services_duration_range','sale_stylists_tip_not_negative','appointments_duration_range','appointments_status_valid','price_levels_percent_range','product_level_prices_price_nonneg','businesses_min_margin_range','supplier_return_items_qty_positive','supplier_payments_amount_positive','businesses_tax_pin_format','businesses_vat_rate_range','products_tax_class_valid','tax_rates_rate_range','tax_rates_code_not_builtin','businesses_inclusive_needs_vat','platform_audit_reason_not_blank','register_shifts_status_valid','register_shifts_float_nonneg','register_shifts_closed_complete','sales_channel_valid','branches_name_not_blank','branches_main_is_active','branch_stock_quantity_nonneg','stock_transfers_different_branches','stock_transfer_items_quantity_positive','integration_connections_provider_check','integration_connections_environment_check','integration_connections_test_status_check','mpesa_payment_requests_status_check','mpesa_payment_requests_amount_positive','mpesa_payment_requests_paid_complete','mpesa_payment_requests_dismissal_complete','mpesa_c2b_payments_amount_positive','mpesa_c2b_payments_trans_id_format','pesapal_payment_requests_status_check','pesapal_payment_requests_amount_positive','pesapal_payment_requests_paid_complete','pesapal_payment_requests_contact_present','pesapal_payment_requests_dismissal_complete','offline_stock_shortfalls_qty_positive','offline_stock_shortfalls_resolved_complete','dining_tables_name_not_blank','dining_tables_seats_positive','table_orders_status_check','table_orders_covers_positive','table_orders_billed_has_sale','table_orders_closed_complete','table_order_items_qty_positive','table_order_items_price_nonneg','table_order_items_void_complete','businesses_service_charge_range','businesses_catering_levy_range','menu_addons_name_not_blank','menu_addons_price_nonneg','table_order_items_addons_array','table_order_items_void_not_billed','platform_quote_settings_single_row','platform_quote_settings_validity_range','platform_quote_settings_vat_range','platform_quote_counters_seq_nonneg','platform_quotes_status_valid','platform_quotes_client_not_blank','platform_quotes_vat_range','platform_quotes_money_nonneg','platform_quotes_discount_within_subtotal','platform_quotes_issued_has_issuer','platform_quote_items_category_valid','platform_quote_items_desc_not_blank','platform_quote_items_qty_positive','platform_quote_items_price_nonneg','platform_quote_services_category_valid','platform_quote_services_name_not_blank','platform_quote_services_price_nonneg','hotel_stays_room_not_blank','hotel_stays_status_valid','hotel_stays_credit_limit_nonneg','hotel_stays_deposit_nonneg','hotel_stays_deposit_within','hotel_stays_checkout_consistent','hotel_reservations_room_not_blank','hotel_reservations_dates_valid','hotel_reservations_status_valid','hotel_reservations_guests_positive','hotel_reservations_money_nonneg','hotel_reservations_checked_in_has_stay','businesses_package_valid','businesses_modules_known','business_invites_package_valid','recipe_items_quantity_positive','recipe_items_not_self','sale_ingredient_usage_quantity_positive','employee_invites_failed_attempts_nonneg','platform_plans_prices_valid','platform_plans_terms_valid','platform_subscriptions_status_valid','platform_subscriptions_cycle_valid','platform_subscriptions_terms_valid','platform_payments_amount_valid','platform_payments_method_valid','platform_payments_status_valid','platform_mpesa_requests_status_valid','platform_mpesa_requests_amount_positive','platform_pesapal_amount_positive','platform_pesapal_status_valid','platform_job_runs_status_valid','platform_job_runs_trigger_valid','platform_reminders_status_valid','business_invites_offer_valid','platform_tickets_subject_not_blank','platform_tickets_category_valid','platform_tickets_priority_valid','platform_tickets_status_valid','platform_ticket_messages_author_valid','platform_ticket_messages_body_valid','platform_service_jobs_kind_valid','platform_service_jobs_status_valid','platform_service_jobs_fee_valid','platform_service_jobs_name_not_blank','platform_service_jobs_done_has_date','platform_licences_kind_valid','platform_licences_status_valid','platform_licences_customer_not_blank','platform_licences_device_format','platform_licences_limits_valid','platform_licences_days_valid','platform_licences_term_has_end','platform_licences_revoked_has_date','platform_licence_events_event_valid','sync_state_single_row','sync_links_status_check','sync_differences_status_check','sales_layby_status_valid','businesses_loyalty_valid','customers_loyalty_points_nonneg','sales_loyalty_nonneg','loyalty_events_kind_valid','loyalty_events_points_nonzero','loyalty_events_balance_nonneg','etims_settings_mode_valid','etims_settings_environment_valid','etims_receipts_kind_valid','etims_receipts_invoice_positive','etims_receipts_status_valid','etims_receipts_signed_complete','etims_z_reports_no_positive','etims_z_reports_period_valid','pharmacy_items_controlled_needs_rx','assistant_keys_label_not_blank','pharmacy_claims_amount_positive','pharmacy_claims_status_valid','pharmacy_claims_paid_complete','pharmacy_batch_usage_qty_positive','pharmacy_batches_qty_valid','pharmacy_batches_batch_not_blank','pharmacy_batches_unique','pharmacy_dispensing_qty_positive','payroll_settings_environment_valid','payroll_settings_limits_positive','payroll_employees_name_not_blank','payroll_employees_salary_nonneg','payroll_runs_status_valid','payroll_runs_period_valid','payroll_runs_approved_consistent','payroll_items_money_nonneg','payroll_items_pay_status_valid','payroll_items_pay_method_valid','payroll_items_paid_has_time','promotions_kind_valid','promotions_min_quantity_positive','promotions_value_valid','promotions_dates_valid','promotions_name_not_blank','stocktakes_status_valid','stocktakes_name_not_blank','stocktakes_approved_complete','stocktake_lines_counted_nonneg','stock_batches_qty_positive','product_packs_units_valid','product_packs_price_nonneg','product_packs_name_not_blank')`
    );
    expect(rows.length).toBe(13); // 12 earlier + businesses_approval_status_valid
    for (const r of rows) expect(r.convalidated, r.conname).toBe(false);
  });
});
