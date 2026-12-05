-- A customer's SHA member number, so the till can fill it in next time. Additive.
ALTER TABLE "customers" ADD COLUMN "sha_member_no" VARCHAR(60);
