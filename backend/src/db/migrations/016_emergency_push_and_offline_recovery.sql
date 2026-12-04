-- ============================================================
-- Migration: 016_emergency_push_and_offline_recovery.sql
-- Purpose  : Add standards-based Web Push subscriptions,
--            persistent SOS real-time/push recovery queue states,
--            retry scheduling, truthful delivery/acknowledgement
--            tracking, and retention expiry timestamps.
-- Safety   : Non-destructive, additive, transactional, idempotent.
-- ============================================================

BEGIN;

-- 1. Persistent Web Push subscription registry per user & device
--    Supports authenticated AbhayaSakhi users and token-verified contacts.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID         NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_email   VARCHAR(255) NULL,
  endpoint        TEXT         NOT NULL UNIQUE,
  p256dh_key      TEXT         NOT NULL,
  auth_secret     TEXT         NOT NULL,
  user_agent      VARCHAR(255) NULL,
  device_label    VARCHAR(100) NULL,
  is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
  last_success_at TIMESTAMPTZ  NULL,
  last_failure_at TIMESTAMPTZ  NULL,
  last_error      TEXT         NULL,
  revoked_at      TIMESTAMPTZ  NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_push_sub_owner_present CHECK (
    user_id IS NOT NULL OR contact_email IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_active
  ON push_subscriptions (user_id, is_active)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_email_active
  ON push_subscriptions (LOWER(contact_email), is_active)
  WHERE contact_email IS NOT NULL;

-- 2. Persistent Real-Time / Web Push recovery queue & truthful status per SOS recipient
ALTER TABLE emergency_event_recipients
  ADD COLUMN IF NOT EXISTS realtime_delivery_status VARCHAR(48) NOT NULL DEFAULT 'QUEUED',
  ADD COLUMN IF NOT EXISTS realtime_attempt_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS realtime_max_attempts INT NOT NULL DEFAULT 8,
  ADD COLUMN IF NOT EXISTS realtime_next_retry_at TIMESTAMPTZ NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS realtime_last_attempt_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS push_sent_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS socket_delivered_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS acknowledged_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS realtime_last_error TEXT NULL,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL DEFAULT (NOW() + INTERVAL '72 hours');

ALTER TABLE emergency_event_recipients
  DROP CONSTRAINT IF EXISTS chk_recipient_realtime_delivery_status;

ALTER TABLE emergency_event_recipients
  ADD CONSTRAINT chk_recipient_realtime_delivery_status CHECK (
    realtime_delivery_status IN (
      'NOT_APPLICABLE',
      'PENDING',
      'QUEUED',
      'SENT_TO_PUSH_SERVICE',
      'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
      'ACKNOWLEDGED',
      'FAILED',
      'EXPIRED'
    )
  );

-- Align only initial uninitialized historical records safely without overwriting existing states or history
UPDATE emergency_event_recipients eer
SET realtime_delivery_status = CASE
  WHEN eer.delivery_status = 'ACKNOWLEDGED' OR eer.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED'
  WHEN EXISTS (
    SELECT 1 FROM emergency_events ee
    WHERE ee.id = eer.event_id AND ee.status IN ('RESOLVED', 'CANCELLED')
  ) THEN 'EXPIRED'
  WHEN eer.delivery_status = 'PENDING' THEN 'PENDING'
  ELSE eer.realtime_delivery_status
END,
realtime_next_retry_at = CASE
  WHEN eer.delivery_status IN ('ACKNOWLEDGED', 'PENDING')
    OR eer.acknowledged_at IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM emergency_events ee
      WHERE ee.id = eer.event_id AND ee.status IN ('RESOLVED', 'CANCELLED')
    ) THEN NULL
  ELSE eer.realtime_next_retry_at
END
WHERE eer.realtime_attempt_count = 0
  AND eer.realtime_delivery_status = 'QUEUED';

CREATE INDEX IF NOT EXISTS idx_emergency_recipients_recovery_queue
  ON emergency_event_recipients (realtime_delivery_status, realtime_next_retry_at)
  WHERE realtime_delivery_status IN ('QUEUED', 'SENT_TO_PUSH_SERVICE', 'SOCKET_DELIVERED_TO_CONNECTED_SESSION');

CREATE INDEX IF NOT EXISTS idx_emergency_recipients_email_active
  ON emergency_event_recipients (LOWER(email), event_id);

-- 3. Extend emergency_notification_attempts for SOCKET & WEB_PUSH channels and truthful statuses
ALTER TABLE emergency_notification_attempts
  DROP CONSTRAINT IF EXISTS chk_attempt_channel,
  DROP CONSTRAINT IF EXISTS chk_attempt_status;

ALTER TABLE emergency_notification_attempts
  ALTER COLUMN status TYPE VARCHAR(48);

ALTER TABLE emergency_notification_attempts
  ADD CONSTRAINT chk_attempt_channel CHECK (
    channel IN ('EMAIL', 'SMS', 'SOCKET', 'WEB_PUSH')
  ),
  ADD CONSTRAINT chk_attempt_status CHECK (
    status IN (
      'QUEUED',
      'SENDING',
      'ACCEPTED',
      'SENT',
      'SENT_TO_PUSH_SERVICE',
      'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
      'DELIVERED',
      'ACKNOWLEDGED',
      'FAILED',
      'EXPIRED',
      'UNKNOWN',
      'UNAVAILABLE'
    )
  );

-- 4. Extend channel-scoped acknowledgement tokens for SOCKET & WEB_PUSH cleanly via pg_constraint lookup
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
    WHERE t.relname = 'emergency_recipient_tokens'
      AND n.nspname = current_schema()
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'channel'
  LOOP
    EXECUTE format('ALTER TABLE emergency_recipient_tokens DROP CONSTRAINT IF EXISTS %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE emergency_recipient_tokens
  ALTER COLUMN channel TYPE VARCHAR(16);

ALTER TABLE emergency_recipient_tokens
  ADD CONSTRAINT emergency_recipient_tokens_channel_check CHECK (
    channel IN ('EMAIL', 'SMS', 'SOCKET', 'WEB_PUSH')
  );

COMMIT;
