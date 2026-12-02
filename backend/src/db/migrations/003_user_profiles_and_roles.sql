-- ============================================================
-- Migration: 003_user_profiles_and_roles.sql
-- Purpose  : Add user roles (USER, MODERATOR, ADMIN) and profile
--            fields (phone_number, bio, profile_photo_url) to users.
-- Safety   : Uses ALTER TABLE ... ADD COLUMN IF NOT EXISTS.
--            Preserves all existing users, credentials, and verification state.
-- ============================================================

-- 1. Add role column with default 'USER' and profile columns
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'USER',
  ADD COLUMN IF NOT EXISTS phone_number VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS bio TEXT NULL,
  ADD COLUMN IF NOT EXISTS profile_photo_url VARCHAR(500) NULL;

-- 2. Add role check constraint idempotently
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_role'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_role CHECK (role IN ('USER', 'MODERATOR', 'ADMIN'));
  END IF;
END $$;

-- 3. Add bio length constraint idempotently (max 500 characters)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_bio_length'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_bio_length CHECK (bio IS NULL OR LENGTH(bio) <= 500);
  END IF;
END $$;

-- 4. Index on role for fast lookups and administration
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
