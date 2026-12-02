-- ============================================================
-- Migration: 002_email_verification.sql
-- Purpose  : Add email verification status to users and
--            create email_verifications table for OTP tracking.
-- Safety   : Uses ALTER TABLE ... ADD COLUMN IF NOT EXISTS and
--            CREATE TABLE IF NOT EXISTS.
--            Preserves all existing users, credentials, and data.
-- ============================================================

-- 1. Add verification tracking columns to the users table
-- Existing accounts default to is_verified = FALSE; none are silently marked verified.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ NULL;

-- 2. Create email_verifications table for secure OTP lifecycle tracking
CREATE TABLE IF NOT EXISTS email_verifications (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email               VARCHAR(255) NOT NULL,
  otp_hash            VARCHAR(255) NOT NULL,
  attempts            INT          NOT NULL DEFAULT 0,
  max_attempts        INT          NOT NULL DEFAULT 5,
  expires_at          TIMESTAMPTZ  NOT NULL,
  resend_available_at TIMESTAMPTZ  NOT NULL,
  consumed_at         TIMESTAMPTZ  NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  -- Sensible verification attempt constraints
  CONSTRAINT chk_attempts_non_negative CHECK (attempts >= 0),
  CONSTRAINT chk_max_attempts_positive CHECK (max_attempts > 0),
  CONSTRAINT chk_attempts_lte_max      CHECK (attempts <= max_attempts)
);

-- 3. Indexes for fast user, email, and active OTP verification lookups
CREATE INDEX IF NOT EXISTS idx_email_verifications_user_id ON email_verifications (user_id);
CREATE INDEX IF NOT EXISTS idx_email_verifications_email ON email_verifications (email);
CREATE INDEX IF NOT EXISTS idx_email_verifications_active ON email_verifications (email, consumed_at, expires_at);
