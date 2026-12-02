-- ============================================================
-- Migration: 005_password_reset_and_session_security.sql
-- Purpose  : Add terms_accepted_at, token_version, password_updated_at
--            to users and create password_resets table for single-use
--            time-limited account recovery tokens.
-- Safety   : Non-destructive additive changes only.
-- ============================================================

-- 1. Add session revocation and terms consent columns to users
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ NULL;

-- 2. Create password_resets table for secure single-use password recovery
CREATE TABLE IF NOT EXISTS password_resets (
  id          UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email       VARCHAR(255) NOT NULL,
  token_hash  VARCHAR(255) NOT NULL,
  expires_at  TIMESTAMPTZ  NOT NULL,
  used_at     TIMESTAMPTZ  NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 3. Indexes for fast recovery lookups and cleanup
CREATE INDEX IF NOT EXISTS idx_password_resets_user_id ON password_resets (user_id);
CREATE INDEX IF NOT EXISTS idx_password_resets_token_hash ON password_resets (token_hash);
CREATE INDEX IF NOT EXISTS idx_password_resets_active ON password_resets (email, used_at, expires_at);
