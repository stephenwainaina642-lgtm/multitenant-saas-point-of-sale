-- Daily AI usage per business, so a free AI quota (or a bill) cannot run away. One row per business per day. Additive.
CREATE TABLE "assistant_usage" (
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id") ON DELETE CASCADE,
  "usage_date" DATE NOT NULL,
  "questions" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("business_id", "usage_date")
);
