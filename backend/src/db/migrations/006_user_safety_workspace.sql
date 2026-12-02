-- ============================================================
-- Migration: 006_user_safety_workspace.sql
-- Purpose  : Add user-scoped PostgreSQL tables for personal safety
--            workspace: trusted_contacts, journeys,
--            user_privacy_settings, and user_activity_logs.
-- Safety   : Non-destructive additive tables only.
-- ============================================================

-- 1. User-controlled privacy & consent preferences
CREATE TABLE IF NOT EXISTS user_privacy_settings (
  user_id                     UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  location_permission_granted BOOLEAN     NOT NULL DEFAULT FALSE,
  share_journey_with_contacts BOOLEAN     NOT NULL DEFAULT FALSE,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. User-owned trusted contacts circle
CREATE TABLE IF NOT EXISTS trusted_contacts (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_name        VARCHAR(100) NOT NULL,
  phone_number        VARCHAR(24)  NOT NULL,
  relationship        VARCHAR(50)  NULL,
  verification_status VARCHAR(20)  NOT NULL DEFAULT 'UNVERIFIED',
  can_view_journey    BOOLEAN      NOT NULL DEFAULT TRUE,
  can_receive_sos     BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_contact_verification_status
    CHECK (verification_status IN ('UNVERIFIED', 'PENDING', 'VERIFIED'))
);

CREATE INDEX IF NOT EXISTS idx_trusted_contacts_user_id ON trusted_contacts (user_id, created_at DESC);

-- 3. Journey Guardian sessions & history
CREATE TABLE IF NOT EXISTS journeys (
  id                   UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin_label         VARCHAR(160) NULL,
  destination_label    VARCHAR(160) NOT NULL,
  status               VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
  interval_minutes     INT          NOT NULL DEFAULT 15,
  started_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  estimated_arrival_at TIMESTAMPTZ  NOT NULL,
  next_check_in_at     TIMESTAMPTZ  NOT NULL,
  last_check_in_at     TIMESTAMPTZ  NULL,
  ended_at             TIMESTAMPTZ  NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_journey_status
    CHECK (status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
  CONSTRAINT chk_journey_interval_positive
    CHECK (interval_minutes BETWEEN 5 AND 180)
);

CREATE INDEX IF NOT EXISTS idx_journeys_user_id_started ON journeys (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_journeys_user_active ON journeys (user_id, status);

-- 4. User-specific audit & safety activity log
CREATE TABLE IF NOT EXISTS user_activity_logs (
  id         UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category   VARCHAR(30)  NOT NULL,
  title      VARCHAR(140) NOT NULL,
  detail     TEXT         NULL,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_activity_category
    CHECK (category IN ('ACCOUNT', 'JOURNEY', 'EMERGENCY', 'PRIVACY', 'CONTACT', 'REPORT'))
);

CREATE INDEX IF NOT EXISTS idx_user_activity_logs_user_created
  ON user_activity_logs (user_id, created_at DESC);
