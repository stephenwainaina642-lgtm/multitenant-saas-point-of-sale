-- An invitation can carry the commercial offer: plan, billing cycle, how it starts and the agreed price.
-- Additive only: every new column is nullable, so existing invitations and sign-ups behave exactly as before.
ALTER TABLE "business_invites"
  ADD COLUMN "plan_id" BIGINT,
  ADD COLUMN "billing_cycle" VARCHAR(10),
  ADD COLUMN "start_mode" VARCHAR(14),
  ADD COLUMN "agreed_price" DECIMAL(12,2),
  ADD COLUMN "trial_days" INTEGER;

ALTER TABLE "business_invites" ADD CONSTRAINT "business_invites_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "platform_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "business_invites" ADD CONSTRAINT "business_invites_offer_valid" CHECK (
  "plan_id" IS NULL OR (
    "billing_cycle" IN ('monthly','annual','one_time')
    AND "start_mode" IN ('trial','pending','complimentary')
    AND "agreed_price" IS NOT NULL AND "agreed_price" >= 0
    AND ("trial_days" IS NULL OR "trial_days" BETWEEN 1 AND 365)
  )
);
