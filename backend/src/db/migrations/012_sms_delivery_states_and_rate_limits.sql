-- ============================================================
-- Migration: 012_sms_delivery_states_and_rate_limits.sql
-- Purpose  : Distinguish real SMS gateway acceptance (ACCEPTED / SENT),
--            unknown, failed, and carrier-confirmed delivery (DELIVERED),
--            plus add indexes for per-phone OTP rate limits & webhooks.
-- Safety   : Strictly additive, non-destructive changes only.
-- ============================================================

-- 1. Extend emergency_event_recipients.sms_delivery_status check constraint
ALTER TABLE emergency_event_recipients
  DROP CONSTRAINT IF EXISTS chk_recipient_sms_delivery_status;

ALTER TABLE emergency_event_recipients
  ADD CONSTRAINT chk_recipient_sms_delivery_status CHECK (
    sms_delivery_status IN (
      'NOT_APPLICABLE',
      'UNCONFIGURED',
      'PENDING',
      'QUEUED',
      'SENDING',
      'ACCEPTED',
      'SENT',
      'DELIVERED',
      'FAILED',
      'UNKNOWN'
    )
  );

-- 2. Extend emergency_notification_attempts.status check constraint
ALTER TABLE emergency_notification_attempts
  DROP CONSTRAINT IF EXISTS chk_attempt_status;

ALTER TABLE emergency_notification_attempts
  ADD CONSTRAINT chk_attempt_status CHECK (
    status IN (
      'SENDING',
      'ACCEPTED',
      'SENT',
      'DELIVERED',
      'FAILED',
      'UNKNOWN',
      'UNAVAILABLE'
    )
  );

-- 3. Per-destination phone number index for SMS OTP rate-limiting & audit queries
CREATE INDEX IF NOT EXISTS idx_phone_otp_phone_recent
  ON phone_otp_verifications (phone_number, created_at DESC);

-- 4. Partial index for webhook delivery-report lookup by MSG91 / Twilio message ID
CREATE INDEX IF NOT EXISTS idx_emergency_rec_sms_msg_id
  ON emergency_event_recipients (sms_provider_message_id)
  WHERE sms_provider_message_id IS NOT NULL;
