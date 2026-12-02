-- ============================================================
-- Migration: 013_phone_otp_lockout_cooldown.sql
-- Purpose  : Support non-permanent temporary lockout cooldowns
--            after max incorrect phone OTP attempts so users
--            can retry cleanly after cooldown expiration.
-- Safety   : Strictly additive, non-destructive.
-- ============================================================

ALTER TABLE phone_otp_verifications
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_phone_otp_lockout
  ON phone_otp_verifications (target_type, target_id, phone_number, locked_until DESC)
  WHERE locked_until IS NOT NULL;
