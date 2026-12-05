-- ============================================================
-- Migration: 019_user_activity_tracking.sql
-- Purpose  : Append-only user activity events and session
--            tracking across Website and Android APK.
-- Safety   : Non-destructive additive changes only. Preserves
--            all existing users and login history records.
-- ============================================================

CREATE TABLE IF NOT EXISTS user_sessions (
  session_id       VARCHAR(64)  PRIMARY KEY,
  user_id          UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform         VARCHAR(20)  NOT NULL CHECK (platform IN ('WEB', 'ANDROID_APK')),
  started_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  ended_at         TIMESTAMPTZ  NULL,
  end_reason       VARCHAR(32)  NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_activity
  ON user_sessions (user_id, last_activity_at DESC);

CREATE TABLE IF NOT EXISTS user_activity_events (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id      VARCHAR(64)  NULL,
  event_type      VARCHAR(32)  NOT NULL CHECK (
    event_type IN (
      'SIGN_IN',
      'APP_OPEN',
      'APP_RESUME',
      'APP_BACKGROUND',
      'SIGN_OUT',
      'SESSION_EXPIRED',
      'SESSION_RESTORED'
    )
  ),
  platform        VARCHAR(20)  NOT NULL CHECK (platform IN ('WEB', 'ANDROID_APK')),
  client_event_id VARCHAR(64)  NULL,
  details         VARCHAR(200) NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_activity_client_event_id
  ON user_activity_events (user_id, client_event_id)
  WHERE client_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_activity_user_created
  ON user_activity_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_activity_type_created
  ON user_activity_events (event_type, created_at DESC);
