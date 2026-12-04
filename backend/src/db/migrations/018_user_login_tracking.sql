-- ============================================================
-- Migration: 018_user_login_tracking.sql
-- Purpose  : Additive user-wise successful sign-in tracking
--            and admin-accessible login history.
-- Safety   : Non-destructive additive changes only. Preserves
--            all existing user records without fabricating
--            historical login counts.
-- ============================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS login_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_login_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ NULL;

CREATE TABLE IF NOT EXISTS user_login_history (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_in_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  auth_method  VARCHAR(32)  NOT NULL DEFAULT 'PASSWORD',
  session_id   VARCHAR(64)  NULL
);

CREATE INDEX IF NOT EXISTS idx_user_login_history_user_time
  ON user_login_history (user_id, logged_in_at DESC);
