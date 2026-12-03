-- Proof that an account owner accepted the Terms and Privacy Policy at sign-up (when, and which version). Additive.
ALTER TABLE "users" ADD COLUMN "terms_accepted_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN "terms_version" VARCHAR(20);
