-- Payroll: employees' salaries, monthly runs with Kenyan statutory deductions, and optional direct M-PESA (B2C) salary payouts
-- released only with the owner's payout PIN. Additive. The Payroll module is switched on per business by the platform team.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_modules_known";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_modules_known"
  CHECK ("modules" <@ ARRAY['tables','rooms','purchasing','documents','layby','loyalty','etims','pharmacy','assistant','payroll']::TEXT[]);

CREATE TABLE "payroll_settings" (
    "business_id" BIGINT NOT NULL,
    "environment" VARCHAR(12) NOT NULL DEFAULT 'sandbox',
    "b2c_shortcode" VARCHAR(10),
    "b2c_initiator" VARCHAR(60),
    "secrets" JSONB NOT NULL DEFAULT '{}',
    "b2c_enabled" BOOLEAN NOT NULL DEFAULT false,
    "pin_hash" VARCHAR(200),
    "pin_failures" INTEGER NOT NULL DEFAULT 0,
    "pin_locked_until" TIMESTAMPTZ(6),
    "daily_limit" DECIMAL(12,2) NOT NULL DEFAULT 200000,
    "per_payment_limit" DECIMAL(12,2) NOT NULL DEFAULT 150000,
    "callback_token" VARCHAR(64) NOT NULL,
    "settings_version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("business_id"),
    CONSTRAINT "payroll_settings_environment_valid" CHECK ("environment" IN ('sandbox','production')),
    CONSTRAINT "payroll_settings_limits_positive" CHECK ("daily_limit" > 0 AND "per_payment_limit" > 0 AND "per_payment_limit" <= "daily_limit")
);
CREATE UNIQUE INDEX "payroll_settings_callback_token_key" ON "payroll_settings"("callback_token");
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "payroll_employees" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20),
    "monthly_salary" DECIMAL(12,2) NOT NULL,
    "apply_statutory" BOOLEAN NOT NULL DEFAULT true,
    "kra_pin" VARCHAR(20),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_employees_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_employees_name_not_blank" CHECK (btrim("name") <> ''),
    CONSTRAINT "payroll_employees_salary_nonneg" CHECK ("monthly_salary" >= 0)
);
CREATE UNIQUE INDEX "payroll_employees_public_id_key" ON "payroll_employees"("public_id");
CREATE INDEX "payroll_employees_business_idx" ON "payroll_employees"("business_id", "is_active");
ALTER TABLE "payroll_employees" ADD CONSTRAINT "payroll_employees_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "payroll_runs" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "period" CHAR(7) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'draft',
    "created_by" BIGINT NOT NULL,
    "approved_by" BIGINT,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_runs_status_valid" CHECK ("status" IN ('draft','approved','cancelled')),
    CONSTRAINT "payroll_runs_period_valid" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "payroll_runs_approved_consistent" CHECK (("status" = 'approved') = ("approved_at" IS NOT NULL) OR "status" = 'cancelled')
);
CREATE UNIQUE INDEX "payroll_runs_public_id_key" ON "payroll_runs"("public_id");
CREATE UNIQUE INDEX "payroll_runs_one_live_per_period" ON "payroll_runs"("business_id", "period") WHERE "status" <> 'cancelled';
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "payroll_items" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "run_id" BIGINT NOT NULL,
    "employee_id" BIGINT NOT NULL,
    "employee_name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20),
    "gross" DECIMAL(12,2) NOT NULL,
    "allowances" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "nssf" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "shif" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "housing_levy" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paye" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "advances" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "other_deductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net" DECIMAL(12,2) NOT NULL,
    "note" VARCHAR(200),
    "pay_status" VARCHAR(12) NOT NULL DEFAULT 'pending',
    "pay_method" VARCHAR(8),
    "originator_id" VARCHAR(60),
    "conversation_id" VARCHAR(80),
    "receipt" VARCHAR(40),
    "failure_reason" VARCHAR(200),
    "initiated_at" TIMESTAMPTZ(6),
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_items_money_nonneg" CHECK ("gross" >= 0 AND "allowances" >= 0 AND "nssf" >= 0 AND "shif" >= 0 AND "housing_levy" >= 0 AND "paye" >= 0 AND "advances" >= 0 AND "other_deductions" >= 0 AND "net" >= 0),
    CONSTRAINT "payroll_items_pay_status_valid" CHECK ("pay_status" IN ('pending','processing','paid','failed','unknown')),
    CONSTRAINT "payroll_items_pay_method_valid" CHECK ("pay_method" IS NULL OR "pay_method" IN ('b2c','manual')),
    CONSTRAINT "payroll_items_paid_has_time" CHECK (("pay_status" = 'paid') = ("paid_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "payroll_items_public_id_key" ON "payroll_items"("public_id");
CREATE UNIQUE INDEX "payroll_items_run_employee_key" ON "payroll_items"("run_id", "employee_id");
CREATE UNIQUE INDEX "payroll_items_originator_key" ON "payroll_items"("originator_id") WHERE "originator_id" IS NOT NULL;
CREATE INDEX "payroll_items_initiated_idx" ON "payroll_items"("business_id", "initiated_at") WHERE "pay_method" = 'b2c';
ALTER TABLE "payroll_items" ADD CONSTRAINT "payroll_items_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_items" ADD CONSTRAINT "payroll_items_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "payroll_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payroll_items" ADD CONSTRAINT "payroll_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "payroll_employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
