-- Advance room bookings for hotels. A booking is a promise of a room for dates; checking the guest in turns it into a normal stay.
-- Rooms are still plain names (as on stays), so no rooms table is needed. Additive.
CREATE TABLE "hotel_reservations" (
    "id" BIGSERIAL NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" BIGINT NOT NULL,
    "customer_id" BIGINT NOT NULL,
    "room_name" VARCHAR(40) NOT NULL,
    "check_in" DATE NOT NULL,
    "check_out" DATE NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'booked',
    "guests" INTEGER NOT NULL DEFAULT 1,
    "rate_per_night" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "deposit_expected" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "notes" VARCHAR(300),
    "stay_id" BIGINT,
    "created_by" BIGINT NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "hotel_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "hotel_reservations_room_not_blank" CHECK (btrim("room_name") <> ''),
    CONSTRAINT "hotel_reservations_dates_valid" CHECK ("check_out" > "check_in"),
    CONSTRAINT "hotel_reservations_status_valid" CHECK ("status" IN ('booked','checked_in','cancelled','no_show')),
    CONSTRAINT "hotel_reservations_guests_positive" CHECK ("guests" >= 1),
    CONSTRAINT "hotel_reservations_money_nonneg" CHECK ("rate_per_night" >= 0 AND "deposit_expected" >= 0),
    CONSTRAINT "hotel_reservations_checked_in_has_stay" CHECK (("status" = 'checked_in') = ("stay_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "hotel_reservations_public_id_key" ON "hotel_reservations"("public_id");
CREATE INDEX "hotel_reservations_room_idx" ON "hotel_reservations"("business_id", lower("room_name"), "check_in");
CREATE INDEX "hotel_reservations_status_idx" ON "hotel_reservations"("business_id", "status", "check_in");
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "hotel_stays"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
