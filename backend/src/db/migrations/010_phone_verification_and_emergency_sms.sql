-- ============================================================
-- Migration: 010_phone_verification_and_emergency_sms.sql
-- Purpose  : Multi-email recipient tokens for Journey Guardian,
--            OTP phone verification & SMS consent for users &
--            trusted contacts, and independent SMS tracking
--            for Emergency SOS alerts.
-- Safety   : Strictly additive, non-destructive changes only.
-- ============================================================

-- 1. Multi-notification hashed token store for Journey Guardian recipients
--    Allows every milestone notification email to carry a valid private link
--    without breaking earlier emails, and revokes all links atomically on revoke.
CREATE TABLE IF NOT EXISTS journey_recipient_tokens (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID         NOT NULL REFERENCES journey_recipients(id) ON DELETE CASCADE,
  journey_id   UUID         NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  token_hash   VARCHAR(255) NOT NULL UNIQUE,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  revoked_at   TIMESTAMPTZ  NULL
);

CREATE INDEX IF NOT EXISTS idx_journey_recipient_tokens_rec
  ON journey_recipient_tokens (recipient_id, revoked_at);

-- 2. User phone verification and explicit SMS consent columns
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS phone_sms_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS phone_sms_consent_at TIMESTAMPTZ NULL;

-- 3. Trusted contact phone verification timestamp and explicit SMS consent columns
ALTER TABLE trusted_contacts
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS sms_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sms_consent_at TIMESTAMPTZ NULL;

-- 4. Phone OTP verification table for users and trusted contacts
CREATE TABLE IF NOT EXISTS phone_otp_verifications (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type         VARCHAR(20)  NOT NULL CHECK (target_type IN ('USER', 'TRUSTED_CONTACT')),
  target_id           UUID         NOT NULL,
  user_id             UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phone_number        VARCHAR(24)  NOT NULL,
  otp_hash            VARCHAR(255) NOT NULL,
  attempts            INT          NOT NULL DEFAULT 0,
  max_attempts        INT          NOT NULL DEFAULT 5,
  expires_at          TIMESTAMPTZ  NOT NULL,
  resend_available_at TIMESTAMPTZ  NOT NULL,
  consumed_at         TIMESTAMPTZ  NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_phone_otp_attempts CHECK (attempts >= 0 AND attempts <= max_attempts)
);

CREATE INDEX IF NOT EXISTS idx_phone_otp_target
  ON phone_otp_verifications (target_type, target_id, consumed_at, expires_at);

-- 5. Independent SMS delivery tracking per Emergency SOS recipient
ALTER TABLE emergency_event_recipients
  ADD COLUMN IF NOT EXISTS sms_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sms_delivery_status VARCHAR(25) NOT NULL DEFAULT 'NOT_APPLICABLE',
  ADD COLUMN IF NOT EXISTS sms_attempt_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sms_last_attempt_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS sms_delivered_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS sms_provider_message_id VARCHAR(255) NULL,
  ADD COLUMN IF NOT EXISTS sms_last_error TEXT NULL;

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
      'DELIVERED',
      'FAILED'
    )
  );

-- 6. Channel-independent acknowledgement tokens for Email and SMS alerts
CREATE TABLE IF NOT EXISTS emergency_recipient_tokens (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID         NOT NULL REFERENCES emergency_event_recipients(id) ON DELETE CASCADE,
  event_id     UUID         NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  channel      VARCHAR(10)  NOT NULL CHECK (channel IN ('EMAIL', 'SMS')),
  token_hash   VARCHAR(255) NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ  NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emergency_rec_tokens_hash
  ON emergency_recipient_tokens (token_hash, expires_at);
