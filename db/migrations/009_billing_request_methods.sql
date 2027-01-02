-- 009: widen billing_requests.method to match the billing UI/API
-- (kpay | wavepay | ayapay | bank | other). Idempotent.
-- Fresh installs get this from db/schema.sql; run this only on a database
-- created before the wider check. Safe to re-run.
ALTER TABLE billing_requests DROP CONSTRAINT IF EXISTS billing_requests_method_check;
ALTER TABLE billing_requests ADD CONSTRAINT billing_requests_method_check
    CHECK (method IN ('kpay', 'wavepay', 'ayapay', 'bank', 'other'));
