-- Cloud sync, step 1 (approved 2 Dec 2026, see docs/cloud-sync-design.md). ADDITIVE ONLY: nothing existing is changed or dropped.
-- 1) A permanent unique id (public_id) on the four tables that lacked one, so a record is the same record on the shop server
--    and in the cloud. Existing rows each get their own new id automatically.
-- 2) Three small bookkeeping tables: sync_state (shop side: progress marks), sync_links and sync_differences (cloud side).
--    All three exist in both databases because both run the same migrations; the side that does not use one simply leaves it empty.

ALTER TABLE "inventory_movements" ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "inventory_movements_public_id_key" ON "inventory_movements"("public_id");

ALTER TABLE "branch_stock" ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "branch_stock_public_id_key" ON "branch_stock"("public_id");

ALTER TABLE "refunds" ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "refunds_public_id_key" ON "refunds"("public_id");

ALTER TABLE "tax_rates" ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "tax_rates_public_id_key" ON "tax_rates"("public_id");

-- Shop side: one row. install_id names this installation; marks say how far each kind of record has been sent.
CREATE TABLE "sync_state" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "install_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "marks" JSONB NOT NULL DEFAULT '{}',
    "last_push_at" TIMESTAMPTZ(6),
    "last_ok_at" TIMESTAMPTZ(6),
    "last_error" VARCHAR(300),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "sync_state_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sync_state_single_row" CHECK ("id" = 1)
);

-- Cloud side: which licence feeds which mirror business, with the sync token stored only as a hash.
CREATE TABLE "sync_links" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "licence_id" BIGINT NOT NULL,
    "business_id" BIGINT NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "install_id" UUID,
    "last_push_at" TIMESTAMPTZ(6),
    "last_ok_at" TIMESTAMPTZ(6),
    "last_error" VARCHAR(300),
    "records_received" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "sync_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sync_links_status_check" CHECK ("status" IN ('active', 'revoked')),
    CONSTRAINT "sync_links_licence_fkey" FOREIGN KEY ("licence_id") REFERENCES "platform_licences"("id") ON DELETE RESTRICT,
    CONSTRAINT "sync_links_business_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "sync_links_public_id_key" ON "sync_links"("public_id");
CREATE UNIQUE INDEX "sync_links_token_hash_key" ON "sync_links"("token_hash");
-- one mirror business per licence, and a business is the mirror of at most one licence
CREATE UNIQUE INDEX "sync_links_licence_id_key" ON "sync_links"("licence_id");
CREATE UNIQUE INDEX "sync_links_business_id_key" ON "sync_links"("business_id");

-- Cloud side: records the cloud refused to overwrite (for example a sale that arrived again with different totals), kept for review.
CREATE TABLE "sync_differences" (
    "id" BIGSERIAL NOT NULL,
    "business_id" BIGINT NOT NULL,
    "entity" VARCHAR(40) NOT NULL,
    "record_public_id" UUID NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "shop_values" JSONB,
    "cloud_values" JSONB,
    "status" VARCHAR(10) NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "resolved_at" TIMESTAMPTZ(6),
    CONSTRAINT "sync_differences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sync_differences_status_check" CHECK ("status" IN ('open', 'resolved')),
    CONSTRAINT "sync_differences_business_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE
);
CREATE INDEX "sync_differences_business_status_idx" ON "sync_differences"("business_id", "status");
