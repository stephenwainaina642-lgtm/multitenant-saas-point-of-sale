-- Optional two-factor sign-in (authenticator app code) for any user, plus single-use recovery codes. Additive.
-- A row with enabled = false is a setup that has not been confirmed yet.
CREATE TABLE "user_two_factor" (
    "user_id" BIGINT NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "last_step" BIGINT NOT NULL DEFAULT 0,
    "recovery_hashes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enabled_at" TIMESTAMPTZ(6),
    CONSTRAINT "user_two_factor_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "user_two_factor_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
