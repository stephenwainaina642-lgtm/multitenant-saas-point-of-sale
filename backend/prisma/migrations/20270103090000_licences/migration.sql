-- Phase 7: licences for local (offline) installs. Additive: two new tables, nothing existing is changed.
-- Like payments and service jobs these are the platform's own commercial records: no foreign key to a business
-- (a local customer may never have a cloud account), so they are kept when a business is erased.
CREATE TABLE "platform_licences" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_name" VARCHAR(255) NOT NULL,
    "plan_name" VARCHAR(120),
    "kind" VARCHAR(10) NOT NULL DEFAULT 'perpetual',
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "device_id" VARCHAR(64) NOT NULL,
    "device_label" VARCHAR(120),
    "modules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "max_employees" INTEGER,
    "max_branches" INTEGER,
    "max_terminals" INTEGER,
    "term_ends_at" TIMESTAMPTZ(6),
    "maintenance_until" TIMESTAMPTZ(6),
    "offline_days" INTEGER NOT NULL DEFAULT 30,
    "grace_days" INTEGER NOT NULL DEFAULT 14,
    "last_check_in_at" TIMESTAMPTZ(6),
    "check_in_count" INTEGER NOT NULL DEFAULT 0,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(300),
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "platform_licences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_licences_kind_valid" CHECK ("kind" IN ('perpetual','term')),
    CONSTRAINT "platform_licences_status_valid" CHECK ("status" IN ('active','revoked')),
    CONSTRAINT "platform_licences_customer_not_blank" CHECK (length(btrim("customer_name")) >= 1),
    CONSTRAINT "platform_licences_device_format" CHECK ("device_id" ~ '^[A-Za-z0-9-]{16,64}$'),
    CONSTRAINT "platform_licences_limits_valid" CHECK (("max_employees" IS NULL OR "max_employees" >= 1) AND ("max_branches" IS NULL OR "max_branches" >= 1) AND ("max_terminals" IS NULL OR "max_terminals" >= 1)),
    CONSTRAINT "platform_licences_days_valid" CHECK ("offline_days" BETWEEN 1 AND 365 AND "grace_days" BETWEEN 0 AND 90),
    CONSTRAINT "platform_licences_term_has_end" CHECK ("kind" <> 'term' OR "term_ends_at" IS NOT NULL),
    CONSTRAINT "platform_licences_revoked_has_date" CHECK ("status" <> 'revoked' OR "revoked_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "platform_licences_public_id_key" ON "platform_licences"("public_id");
-- One device runs one live licence: a second active licence for the same device is refused by the database.
CREATE UNIQUE INDEX "platform_licences_one_active_per_device" ON "platform_licences"("device_id") WHERE "status" = 'active';
CREATE INDEX "platform_licences_status_idx" ON "platform_licences"("status", "created_at" DESC);

CREATE TABLE "platform_licence_events" (
    "id" BIGSERIAL NOT NULL,
    "licence_id" BIGINT NOT NULL,
    "admin_id" BIGINT,
    "event" VARCHAR(20) NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "platform_licence_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_licence_events_licence_fkey" FOREIGN KEY ("licence_id") REFERENCES "platform_licences"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "platform_licence_events_event_valid" CHECK ("event" IN ('issued','file_downloaded','checked_in','revoked','rebound','updated','check_in_refused'))
);
CREATE INDEX "platform_licence_events_licence_idx" ON "platform_licence_events"("licence_id", "created_at" DESC);
