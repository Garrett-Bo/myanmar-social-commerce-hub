-- 012: cleanup/hardening 35-40 (per-shop opening hours, session idle
-- timeout tracking). Idempotent. Fresh installs also get this from
-- db/schema.sql (appended at the end).
-- Slips stay data-only; pricing is untouched.

-- Per-shop opening hours (40): Burmese display text answered verbatim by
-- zero-cost rule replies. NULL/blank = not configured, never invented.
ALTER TABLE shops ADD COLUMN IF NOT EXISTS opening_hours_text TEXT
  CHECK (opening_hours_text IS NULL OR char_length(opening_hours_text) <= 200);

-- Session idle timeout (39): last activity stamp. NULL on rows that
-- predate this migration; the app stamps them on first request instead
-- of logging everyone out.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen_at ON sessions (last_seen_at);
