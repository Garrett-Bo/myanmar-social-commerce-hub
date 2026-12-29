-- Phase 4: conversations + messages (supersedes 001 zero-chat-storage note;
-- Bo approved real inbox storage 2026-12-29). Run after 001-004.
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','tiktok')),
  customer_platform_id TEXT NOT NULL,
  customer_name TEXT,
  ai_status TEXT NOT NULL DEFAULT 'auto' CHECK (ai_status IN ('auto','paused','human_takeover')),
  last_message TEXT,
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_conversation_shop_platform_customer UNIQUE (shop_id, platform, customer_platform_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','tiktok')),
  platform_message_id TEXT,
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer','ai','human_agent')),
  raw_content TEXT NOT NULL,
  normalized_content TEXT,
  media_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Idempotency: one row per platform message per shop (webhook retries dedupe).
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_platform_message
  ON messages (shop_id, platform, platform_message_id)
  WHERE platform_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_shop_last ON conversations (shop_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at);
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "member_read_conversations" ON conversations;
CREATE POLICY "member_read_conversations" ON conversations FOR SELECT
  USING (EXISTS (SELECT 1 FROM shop_members m WHERE m.shop_id = conversations.shop_id AND m.user_id = auth.uid()));
DROP POLICY IF EXISTS "member_update_conversations" ON conversations;
CREATE POLICY "member_update_conversations" ON conversations FOR UPDATE
  USING (EXISTS (SELECT 1 FROM shop_members m WHERE m.shop_id = conversations.shop_id AND m.user_id = auth.uid()));
DROP POLICY IF EXISTS "member_read_messages" ON messages;
CREATE POLICY "member_read_messages" ON messages FOR SELECT
  USING (EXISTS (SELECT 1 FROM shop_members m WHERE m.shop_id = messages.shop_id AND m.user_id = auth.uid()));
-- Writes happen via service-role in webhook routes (bypasses RLS); no anon/authenticated INSERT policy.
