-- ============================================================
-- Migration: 007_trusted_contacts_verification_consent.sql
-- Purpose  : Add contact email, verification status fields,
--            explicit consent/location permission, OTP table,
--            and invitation token table for Trusted Contacts.
-- Safety   : Non-destructive additive schema changes only.
-- ============================================================

-- 1. Extend trusted_contacts with email, phone/email verification tracking,
--    invitation consent status, and granular location sharing permission
ALTER TABLE trusted_contacts
  ADD COLUMN IF NOT EXISTS email VARCHAR(255) NULL,
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS phone_verification_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_SMS_PROVIDER',
  ADD COLUMN IF NOT EXISTS invitation_status VARCHAR(20) NOT NULL DEFAULT 'NOT_SENT',
  ADD COLUMN IF NOT EXISTS consent_responded_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS can_view_location BOOLEAN NOT NULL DEFAULT FALSE;

-- Drop and recreate constraints idempotently
ALTER TABLE trusted_contacts
  DROP CONSTRAINT IF EXISTS chk_phone_verification_status,
  DROP CONSTRAINT IF EXISTS chk_invitation_status;

ALTER TABLE trusted_contacts
  ADD CONSTRAINT chk_phone_verification_status
    CHECK (phone_verification_status IN ('PENDING_SMS_PROVIDER', 'UNVERIFIED', 'VERIFIED')),
  ADD CONSTRAINT chk_invitation_status
    CHECK (invitation_status IN ('NOT_SENT', 'PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'REVOKED'));

-- Prevent duplicate email or phone numbers per user
CREATE UNIQUE INDEX IF NOT EXISTS uq_trusted_contacts_user_email
  ON trusted_contacts (user_id, LOWER(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_trusted_contacts_user_phone
  ON trusted_contacts (user_id, phone_number);

-- 2. Contact email ownership OTP verification table
CREATE TABLE IF NOT EXISTS contact_email_verifications (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id          UUID         NOT NULL REFERENCES trusted_contacts(id) ON DELETE CASCADE,
  user_id             UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email               VARCHAR(255) NOT NULL,
  otp_hash            VARCHAR(255) NOT NULL,
  attempts            INT          NOT NULL DEFAULT 0,
  max_attempts        INT          NOT NULL DEFAULT 5,
  expires_at          TIMESTAMPTZ  NOT NULL,
  resend_available_at TIMESTAMPTZ  NOT NULL,
  consumed_at         TIMESTAMPTZ  NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_contact_otp_attempts_non_neg CHECK (attempts >= 0),
  CONSTRAINT chk_contact_otp_attempts_lte_max CHECK (attempts <= max_attempts)
);

CREATE INDEX IF NOT EXISTS idx_contact_email_verif_contact
  ON contact_email_verifications (contact_id, consumed_at, expires_at);

-- 3. Trusted contact invitation & consent token table
CREATE TABLE IF NOT EXISTS contact_invitations (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id   UUID         NOT NULL REFERENCES trusted_contacts(id) ON DELETE CASCADE,
  user_id      UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email        VARCHAR(255) NOT NULL,
  token_hash   VARCHAR(255) NOT NULL,
  expires_at   TIMESTAMPTZ  NOT NULL,
  responded_at TIMESTAMPTZ  NULL,
  decision     VARCHAR(20)  NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_contact_invitation_decision
    CHECK (decision IS NULL OR decision IN ('ACCEPTED', 'DECLINED'))
);

CREATE INDEX IF NOT EXISTS idx_contact_invitations_token_hash
  ON contact_invitations (token_hash);

CREATE INDEX IF NOT EXISTS idx_contact_invitations_contact
  ON contact_invitations (contact_id, responded_at, expires_at);
