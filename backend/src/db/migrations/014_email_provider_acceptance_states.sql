-- ============================================================
-- Migration: 014_email_provider_acceptance_states.sql
-- Purpose  : Distinguish email provider acceptance (ACCEPTED) and
--            ambiguous/timed-out outcomes (UNKNOWN) from verified
--            delivery confirmation (DELIVERED) without altering or
--            deleting any existing historical records.
-- Safety   : Transactional, additive, and idempotent.
-- ============================================================

BEGIN;

-- 1. Extend emergency_event_recipients.delivery_status CHECK constraint
ALTER TABLE emergency_event_recipients
  DROP CONSTRAINT IF EXISTS chk_recipient_delivery_status;

ALTER TABLE emergency_event_recipients
  ADD CONSTRAINT chk_recipient_delivery_status CHECK (
    delivery_status IN (
      'PENDING',
      'QUEUED',
      'SENDING',
      'ACCEPTED',
      'DELIVERED',
      'FAILED',
      'UNKNOWN',
      'ACKNOWLEDGED'
    )
  );

-- 2. Extend emergency_events.status CHECK constraint while preserving historical values
ALTER TABLE emergency_events
  DROP CONSTRAINT IF EXISTS chk_emergency_event_status;

ALTER TABLE emergency_events
  ADD CONSTRAINT chk_emergency_event_status CHECK (
    status IN (
      'CONFIRMATION_PENDING',
      'CANCELLED',
      'ACTIVE',
      'NOTIFICATIONS_QUEUED',
      'NOTIFICATIONS_ACCEPTED',
      'NOTIFICATIONS_PARTIALLY_ACCEPTED',
      'NOTIFICATIONS_PARTIALLY_DELIVERED',
      'NOTIFICATIONS_DELIVERED',
      'NOTIFICATIONS_UNKNOWN',
      'NOTIFICATION_FAILURE',
      'RESOLVED'
    )
  );

-- 3. Extend journey_notifications.status CHECK constraint idempotently
--    (Migration 009 created an inline unnamed single-column CHECK constraint on status)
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
    WHERE t.relname = 'journey_notifications'
      AND n.nspname = current_schema()
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'status'
  LOOP
    EXECUTE format('ALTER TABLE journey_notifications DROP CONSTRAINT IF EXISTS %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE journey_notifications
  ADD CONSTRAINT chk_journey_notifications_status CHECK (
    status IN ('ACCEPTED', 'DELIVERED', 'FAILED', 'UNKNOWN')
  );

COMMIT;
