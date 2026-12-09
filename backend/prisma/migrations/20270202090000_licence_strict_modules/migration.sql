-- Licences sold by module. Licences issued before this point never listed Expenses, Shifts, Branches, the M-PESA statement or
-- Staff & roles (they were core), so those keep working on them. A licence with strict_modules = true means exactly the modules
-- it lists. Additive; every existing licence stays as it was (strict_modules = false).
ALTER TABLE "platform_licences" ADD COLUMN "strict_modules" BOOLEAN NOT NULL DEFAULT false;
