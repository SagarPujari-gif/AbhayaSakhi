-- ============================================================
-- Migration: 001_create_users_table.sql
-- Purpose  : Create the users table for AbhayaSakhi auth.
-- Safety   : Uses IF NOT EXISTS — safe to re-run; never drops
--            or truncates existing data.
-- ============================================================

-- Enable the pgcrypto extension for gen_random_uuid()
-- (available by default in PostgreSQL 13+; harmless if already enabled)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
  id           UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name    VARCHAR(100)  NOT NULL,
  email        VARCHAR(255)  NOT NULL,
  password_hash TEXT         NOT NULL,
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Constraints
  CONSTRAINT users_email_unique UNIQUE (email),
  CONSTRAINT users_email_format CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT users_full_name_notempty CHECK (LENGTH(TRIM(full_name)) > 0)
);

-- Index on email for fast lookup during login
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

-- Trigger function: auto-update updated_at on every row update
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Attach trigger to users table (drop first to make it idempotent)
DROP TRIGGER IF EXISTS set_users_updated_at ON users;
CREATE TRIGGER set_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();
