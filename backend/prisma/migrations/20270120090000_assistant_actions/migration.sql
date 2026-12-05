-- A voice key may be allowed to record sales and stock moves (always after a spoken read-back and a yes). Off by default. Additive.
ALTER TABLE "assistant_keys" ADD COLUMN "can_act" BOOLEAN NOT NULL DEFAULT false;
