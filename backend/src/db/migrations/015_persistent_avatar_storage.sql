-- ============================================================
-- Migration: 015_persistent_avatar_storage.sql
-- Purpose  : Create dedicated user_avatars table for persistent
--            PostgreSQL BYTEA profile photo storage without
--            altering or clearing existing users or URLs.
-- Safety   : Transactional, additive, and idempotent.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS user_avatars (
  user_id     UUID         PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime_type   VARCHAR(64)  NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  data        BYTEA        NOT NULL,
  size_bytes  INTEGER      NOT NULL CHECK (
    size_bytes > 0
    AND size_bytes <= 1048576
    AND octet_length(data) = size_bytes
  ),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_user_avatars_updated_at ON user_avatars;
CREATE TRIGGER set_user_avatars_updated_at
  BEFORE UPDATE ON user_avatars
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

COMMIT;
