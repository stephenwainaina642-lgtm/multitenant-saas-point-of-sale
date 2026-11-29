-- Additive: job run history, reminder log (one row per reminder, so none is ever sent twice) and editable message templates.
CREATE TABLE "platform_job_runs" (
    "id" BIGSERIAL NOT NULL,
    "trigger" VARCHAR(12) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),
    "summary" JSONB,
    "error" TEXT,
    CONSTRAINT "platform_job_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_job_runs_status_valid" CHECK ("status" IN ('running','ok','failed')),
    CONSTRAINT "platform_job_runs_trigger_valid" CHECK ("trigger" IN ('schedule','manual'))
);
CREATE INDEX "platform_job_runs_started_idx" ON "platform_job_runs"("started_at" DESC);
-- At most one run may be "running" at any moment; the database itself refuses a second one, even if two start together.
CREATE UNIQUE INDEX "platform_job_runs_one_running" ON "platform_job_runs"((true)) WHERE "status" = 'running';

CREATE TABLE "platform_reminders" (
    "id" BIGSERIAL NOT NULL,
    "business_id" BIGINT NOT NULL,
    "business_name" VARCHAR(255) NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "channel" VARCHAR(10) NOT NULL DEFAULT 'email',
    "recipient" VARCHAR(255) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_reminders_status_valid" CHECK ("status" IN ('pending','sent','failed'))
);
-- One reminder of each kind per renewal period per channel: the guarantee against double sending.
CREATE UNIQUE INDEX "platform_reminders_once_key" ON "platform_reminders"("business_id", "kind", "period_end", "channel");
CREATE INDEX "platform_reminders_created_idx" ON "platform_reminders"("created_at" DESC);

CREATE TABLE "platform_message_templates" (
    "kind" VARCHAR(24) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" BIGINT,
    CONSTRAINT "platform_message_templates_pkey" PRIMARY KEY ("kind")
);
