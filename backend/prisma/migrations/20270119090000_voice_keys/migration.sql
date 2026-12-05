-- Private voice keys: let a person's phone assistant (Siri Shortcut, Android voice app) ask the shop's numbers, read-only. Additive.
CREATE TABLE "assistant_keys" (
  "id" BIGSERIAL PRIMARY KEY,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  "business_id" BIGINT NOT NULL REFERENCES "businesses"("id"),
  "user_id" BIGINT NOT NULL REFERENCES "users"("id"),
  "label" VARCHAR(60) NOT NULL,
  "key_hash" CHAR(64) NOT NULL UNIQUE,
  "hint" VARCHAR(8) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "last_used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  CONSTRAINT "assistant_keys_label_not_blank" CHECK (length(btrim("label")) > 0)
);
CREATE INDEX "assistant_keys_owner_idx" ON "assistant_keys"("business_id", "user_id");
