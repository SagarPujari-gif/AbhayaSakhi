-- ============================================================
-- Migration: 011_community_safety_map.sql
-- Purpose  : Add community_safety_reports table for public
--            safety intelligence mapping and moderation, plus
--            optional destination/heading fields for Live Journey
--            Guardian route visualization.
-- Safety   : Non-destructive additive changes only.
-- ============================================================

-- 1. Optional heading & authorized destination coordinates on journeys
ALTER TABLE journeys
  ADD COLUMN IF NOT EXISTS last_heading DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS origin_lat DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS origin_lng DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS destination_lat DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS destination_lng DOUBLE PRECISION NULL;

ALTER TABLE journeys
  DROP CONSTRAINT IF EXISTS chk_journey_last_heading;

ALTER TABLE journeys
  ADD CONSTRAINT chk_journey_last_heading
    CHECK (last_heading IS NULL OR (last_heading >= 0 AND last_heading <= 360));

-- 2. Public-space community safety concerns (never stores or exposes live personal telemetry)
CREATE TABLE IF NOT EXISTS community_safety_reports (
  id                UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category          VARCHAR(30)      NOT NULL,
  title             VARCHAR(140)     NOT NULL,
  description       TEXT             NOT NULL CHECK (LENGTH(description) <= 600),
  area_label        VARCHAR(160)     NOT NULL,
  lat               DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng               DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
  moderation_status VARCHAR(25)      NOT NULL DEFAULT 'PENDING_REVIEW',
  safety_guidance   TEXT             NULL,
  reviewed_by       UUID             NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at       TIMESTAMPTZ      NULL,
  created_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ      NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_safety_report_category CHECK (
    category IN (
      'STREETLIGHT',
      'BUS_STOP',
      'PATHWAY',
      'ISOLATED_STRETCH',
      'PUBLIC_TRANSIT',
      'CROWDED_HUB'
    )
  ),
  CONSTRAINT chk_safety_report_moderation CHECK (
    moderation_status IN (
      'PENDING_REVIEW',
      'UNDER_REVIEW',
      'VERIFIED_FINDING',
      'RESOLVED_BY_CIVIC',
      'DISMISSED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_safety_reports_status_created
  ON community_safety_reports (moderation_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_safety_reports_category
  ON community_safety_reports (category, moderation_status);

CREATE INDEX IF NOT EXISTS idx_safety_reports_coords
  ON community_safety_reports (lat, lng);
