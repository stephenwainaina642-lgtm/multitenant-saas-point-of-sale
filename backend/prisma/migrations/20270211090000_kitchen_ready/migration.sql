-- Kitchen board: when the kitchen marks a sent item ready. Nothing changes for existing orders.
ALTER TABLE "table_order_items" ADD COLUMN "ready_at" TIMESTAMPTZ(6);
CREATE INDEX "table_order_items_kitchen_idx" ON "table_order_items"("business_id", "sent_at") WHERE "sent_at" IS NOT NULL AND "ready_at" IS NULL AND "voided_at" IS NULL;
