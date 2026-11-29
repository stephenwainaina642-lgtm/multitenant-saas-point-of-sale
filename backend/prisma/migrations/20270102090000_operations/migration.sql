-- Phase 6 (operations): support tickets with their messages, and installation / training job tracking.
-- Additive only: three new tables, nothing existing is changed.

CREATE TABLE "platform_tickets" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "created_by_user_id" BIGINT,
    "subject" VARCHAR(200) NOT NULL,
    "category" VARCHAR(20) NOT NULL DEFAULT 'other',
    "priority" VARCHAR(10) NOT NULL DEFAULT 'normal',
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "customer_unread" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "last_message_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "closed_at" TIMESTAMPTZ(6),
    CONSTRAINT "platform_tickets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_tickets_business_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "platform_tickets_subject_not_blank" CHECK (length(btrim("subject")) >= 3),
    CONSTRAINT "platform_tickets_category_valid" CHECK ("category" IN ('billing','technical','training','other')),
    CONSTRAINT "platform_tickets_priority_valid" CHECK ("priority" IN ('low','normal','high')),
    CONSTRAINT "platform_tickets_status_valid" CHECK ("status" IN ('open','in_progress','waiting_customer','resolved','closed'))
);
CREATE UNIQUE INDEX "platform_tickets_public_id_key" ON "platform_tickets"("public_id");
CREATE INDEX "platform_tickets_business_idx" ON "platform_tickets"("business_id", "last_message_at" DESC);
CREATE INDEX "platform_tickets_status_idx" ON "platform_tickets"("status", "last_message_at" DESC);

CREATE TABLE "platform_ticket_messages" (
    "id" BIGSERIAL NOT NULL,
    "ticket_id" BIGINT NOT NULL,
    "author_type" VARCHAR(10) NOT NULL,
    "author_name" VARCHAR(120) NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "platform_ticket_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_ticket_messages_ticket_fkey" FOREIGN KEY ("ticket_id") REFERENCES "platform_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "platform_ticket_messages_author_valid" CHECK ("author_type" IN ('customer','platform')),
    CONSTRAINT "platform_ticket_messages_body_valid" CHECK (length(btrim("body")) BETWEEN 1 AND 4000)
);
CREATE INDEX "platform_ticket_messages_ticket_idx" ON "platform_ticket_messages"("ticket_id", "created_at");

-- Installation, training and data-import jobs. Like payments, these are the platform's own commercial records:
-- no foreign key to the business (the name is copied in), so they survive "Erase forever".
CREATE TABLE "platform_service_jobs" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT,
    "business_name" VARCHAR(255) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'requested',
    "scheduled_for" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "fee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "assigned_to" VARCHAR(120),
    "notes" TEXT,
    "created_by" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "platform_service_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_service_jobs_kind_valid" CHECK ("kind" IN ('installation','training','data_import','other')),
    CONSTRAINT "platform_service_jobs_status_valid" CHECK ("status" IN ('requested','scheduled','done','cancelled')),
    CONSTRAINT "platform_service_jobs_fee_valid" CHECK ("fee" >= 0),
    CONSTRAINT "platform_service_jobs_name_not_blank" CHECK (length(btrim("business_name")) >= 1),
    CONSTRAINT "platform_service_jobs_done_has_date" CHECK ("status" <> 'done' OR "completed_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "platform_service_jobs_public_id_key" ON "platform_service_jobs"("public_id");
CREATE INDEX "platform_service_jobs_status_idx" ON "platform_service_jobs"("status", "scheduled_for");
