-- Sync indexes that already exist in the database
CREATE INDEX IF NOT EXISTS "order_status_history_sellerOrderId_idx" ON "order_status_history"("sellerOrderId");

CREATE INDEX IF NOT EXISTS "users_role_idx" ON "users"("role");

CREATE INDEX IF NOT EXISTS "users_status_idx" ON "users"("status");
