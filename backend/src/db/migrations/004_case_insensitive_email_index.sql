-- ============================================================
-- Migration: 004_case_insensitive_email_index.sql
-- Purpose  : Enforce case-insensitive email uniqueness at the DB level.
-- Safety   : Uses CREATE UNIQUE INDEX IF NOT EXISTS.
-- ============================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
