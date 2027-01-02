-- 010: security / billing / auth hardening (rescan topics 1-18).
-- Idempotent. Fresh installs also get all of this from db/schema.sql
-- (the baseline); existing databases upgrade by running the migration
-- runner (npm run db:migrate), which tracks applied versions in
-- schema_migrations. Safe to re-run.

-- Email verification: unverified accounts cannot be admin, accept
-- invitations, or create shops. Existing users start unverified and
-- verify via the emailed link (or a password reset, which also
-- verifies); seed users are inserted verified.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

-- Channel ownership: one (platform, page_id) belongs to ONE shop.
-- Partial index: disconnected rows and empty legacy page_ids do not
-- block a legitimate reconnect/transfer.
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_platform_page_global
    ON channel_connections (platform, page_id)
    WHERE page_id IS NOT NULL AND page_id <> '' AND status <> 'disconnected';

-- Period-bound add-ons: extras stop counting after extras_expire_at
-- unless a renewal that charges for them extends it.
ALTER TABLE shop_subscriptions
    ADD COLUMN IF NOT EXISTS extras_expire_at TIMESTAMPTZ;
UPDATE shop_subscriptions
   SET extras_expire_at = COALESCE(current_period_end, trial_ends_at)
 WHERE extras_expire_at IS NULL
   AND (paid_connections > 1 OR paid_seats > 1);

-- Billing claims expire; duplicate blocking is shop-scoped for pending
-- claims (no cross-shop DoS) while an approved txn stays globally
-- unique so it can never be approved twice.
ALTER TABLE billing_requests ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
UPDATE billing_requests
   SET expires_at = created_at + INTERVAL '7 days'
 WHERE expires_at IS NULL;
ALTER TABLE billing_requests DROP CONSTRAINT IF EXISTS billing_requests_status_check;
ALTER TABLE billing_requests ADD CONSTRAINT billing_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired'));
DROP INDEX IF EXISTS billing_requests_txn_unique_idx;
CREATE UNIQUE INDEX IF NOT EXISTS billing_requests_txn_shop_unique_idx
    ON billing_requests (shop_id, method, lower(txn_id))
    WHERE txn_id IS NOT NULL AND txn_id <> ''
      AND status IN ('pending', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS billing_requests_txn_approved_unique_idx
    ON billing_requests (method, lower(txn_id))
    WHERE txn_id IS NOT NULL AND txn_id <> '' AND status = 'approved';
CREATE INDEX IF NOT EXISTS billing_requests_pending_expiry_idx
    ON billing_requests (expires_at) WHERE status = 'pending';

-- AI reservations close the check-then-reply allowance race.
CREATE TABLE IF NOT EXISTS ai_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('ai', 'slip_vision')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_reservations_shop_expiry
    ON ai_reservations (shop_id, expires_at);
