-- ============================================================
-- Migration: 017_live_sos_location_and_nearby_helpers.sql
-- Purpose  : Add live SOS GPS sharing state & breadcrumb table,
--            plus privacy-preserving Nearby Verified Helpers
--            (<= 1 km) profiles, time-limited requests, offers,
--            coordination messages, and access audit logs.
-- Safety   : Non-destructive, additive, transactional, idempotent.
--            Preserves all existing users, contacts, events, and logs.
-- ============================================================

BEGIN;

-- 1. Live GPS sharing state & update tracking on Emergency SOS events
ALTER TABLE emergency_events
  ADD COLUMN IF NOT EXISTS location_sharing_state VARCHAR(20) NOT NULL DEFAULT 'OFF',
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS location_revoked_at TIMESTAMPTZ NULL;

ALTER TABLE emergency_events
  DROP CONSTRAINT IF EXISTS chk_emergency_location_sharing_state;

ALTER TABLE emergency_events
  ADD CONSTRAINT chk_emergency_location_sharing_state CHECK (
    location_sharing_state IN ('OFF', 'LIVE', 'STOPPED')
  );

UPDATE emergency_events
SET location_sharing_state = CASE
      WHEN status IN ('RESOLVED', 'CANCELLED') THEN 'STOPPED'
      ELSE 'LIVE'
    END,
    location_updated_at = COALESCE(location_updated_at, activated_at)
WHERE share_location = TRUE
  AND location_sharing_state = 'OFF';

CREATE TABLE IF NOT EXISTS emergency_location_points (
  id               UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         UUID             NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  user_id          UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat              DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng              DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
  accuracy_meters  DOUBLE PRECISION NULL,
  client_timestamp TIMESTAMPTZ      NULL,
  recorded_at      TIMESTAMPTZ      NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emergency_location_points_event_time
  ON emergency_location_points (event_id, recorded_at DESC);

-- 2. Participating Verified Nearby Helper profiles (opt-in only, distinct from contacts/public places)
CREATE TABLE IF NOT EXISTS nearby_helper_profiles (
  user_id              UUID             PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  opted_in             BOOLEAN          NOT NULL DEFAULT FALSE,
  verification_status  VARCHAR(20)      NOT NULL DEFAULT 'PENDING',
  verified_by          UUID             NULL REFERENCES users(id) ON DELETE SET NULL,
  verified_at          TIMESTAMPTZ      NULL,
  review_note          TEXT             NULL,
  availability_status  VARCHAR(20)      NOT NULL DEFAULT 'OFFLINE',
  last_lat             DOUBLE PRECISION NULL,
  last_lng             DOUBLE PRECISION NULL,
  last_accuracy_meters DOUBLE PRECISION NULL,
  location_updated_at  TIMESTAMPTZ      NULL,
  consent_accepted_at  TIMESTAMPTZ      NULL,
  created_at           TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ      NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_nearby_helper_verification CHECK (
    verification_status IN ('PENDING', 'APPROVED', 'REJECTED', 'VERIFIED', 'SUSPENDED')
  ),
  CONSTRAINT chk_nearby_helper_availability CHECK (
    availability_status IN ('OFFLINE', 'AVAILABLE', 'BUSY')
  ),
  CONSTRAINT chk_nearby_helper_lat CHECK (
    last_lat IS NULL OR (last_lat >= -90 AND last_lat <= 90)
  ),
  CONSTRAINT chk_nearby_helper_lng CHECK (
    last_lng IS NULL OR (last_lng >= -180 AND last_lng <= 180)
  )
);

ALTER TABLE nearby_helper_profiles
  ADD COLUMN IF NOT EXISTS review_note TEXT NULL;

ALTER TABLE nearby_helper_profiles
  DROP CONSTRAINT IF EXISTS chk_nearby_helper_verification;

ALTER TABLE nearby_helper_profiles
  ADD CONSTRAINT chk_nearby_helper_verification CHECK (
    verification_status IN ('PENDING', 'APPROVED', 'REJECTED', 'VERIFIED', 'SUSPENDED')
  );

UPDATE nearby_helper_profiles
SET verification_status = CASE
      WHEN verification_status = 'VERIFIED' THEN 'APPROVED'
      WHEN verification_status = 'SUSPENDED' THEN 'REJECTED'
      ELSE verification_status
    END
WHERE verification_status IN ('VERIFIED', 'SUSPENDED');

CREATE TABLE IF NOT EXISTS nearby_helper_profile_audits (
  id                           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id               UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_user_id                UUID        NULL REFERENCES users(id) ON DELETE SET NULL,
  action                       VARCHAR(40) NOT NULL,
  previous_verification_status VARCHAR(20) NULL,
  next_verification_status     VARCHAR(20) NULL,
  previous_availability_status VARCHAR(20) NULL,
  next_availability_status     VARCHAR(20) NULL,
  note                         TEXT        NULL,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nearby_helper_profile_audits_target
  ON nearby_helper_profile_audits (target_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nearby_helper_profiles_active
  ON nearby_helper_profiles (opted_in, verification_status, availability_status, location_updated_at DESC);

-- 3. Time-limited Emergency Nearby Help requests (strict <= 1 km radius)
CREATE TABLE IF NOT EXISTS nearby_help_requests (
  id                                 UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id                           UUID             NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  owner_user_id                      UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status                             VARCHAR(20)      NOT NULL DEFAULT 'SEARCHING',
  radius_meters                      INT              NOT NULL DEFAULT 1000,
  request_lat                        DOUBLE PRECISION NOT NULL CHECK (request_lat >= -90 AND request_lat <= 90),
  request_lng                        DOUBLE PRECISION NOT NULL CHECK (request_lng >= -180 AND request_lng <= 180),
  request_accuracy_meters            DOUBLE PRECISION NULL,
  share_owner_name                   BOOLEAN          NOT NULL DEFAULT TRUE,
  share_owner_phone                  BOOLEAN          NOT NULL DEFAULT FALSE,
  share_precise_location_after_accept BOOLEAN         NOT NULL DEFAULT TRUE,
  consent_accepted_at                TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  helper_notified_count              INT              NOT NULL DEFAULT 0,
  accepted_helper_user_id            UUID             NULL REFERENCES users(id) ON DELETE SET NULL,
  accepted_at                        TIMESTAMPTZ      NULL,
  expires_at                         TIMESTAMPTZ      NOT NULL,
  cancelled_at                       TIMESTAMPTZ      NULL,
  resolved_at                        TIMESTAMPTZ      NULL,
  created_at                         TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at                         TIMESTAMPTZ      NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_nearby_help_request_status CHECK (
    status IN ('SEARCHING', 'ACCEPTED', 'CANCELLED', 'RESOLVED', 'EXPIRED')
  ),
  CONSTRAINT chk_nearby_help_radius CHECK (
    radius_meters > 0 AND radius_meters <= 1000
  )
);

CREATE INDEX IF NOT EXISTS idx_nearby_help_requests_event
  ON nearby_help_requests (event_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nearby_help_requests_status_exp
  ON nearby_help_requests (status, expires_at);

-- 4. Targeted helper offers with short-lived revocable access tokens
CREATE TABLE IF NOT EXISTS nearby_help_offers (
  id                     UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id             UUID         NOT NULL REFERENCES nearby_help_requests(id) ON DELETE CASCADE,
  helper_user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  distance_meters        INT          NOT NULL,
  approximate_area_label VARCHAR(120) NOT NULL,
  status                 VARCHAR(20)  NOT NULL DEFAULT 'NOTIFIED',
  access_token_hash      VARCHAR(255) NULL,
  token_expires_at       TIMESTAMPTZ  NULL,
  token_revoked_at       TIMESTAMPTZ  NULL,
  push_delivery_status   VARCHAR(32)  NOT NULL DEFAULT 'NOT_ATTEMPTED',
  push_last_error        TEXT         NULL,
  helper_note            TEXT         NULL,
  responded_at           TIMESTAMPTZ  NULL,
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_nearby_help_offer_request_helper UNIQUE (request_id, helper_user_id),
  CONSTRAINT chk_nearby_help_offer_status CHECK (
    status IN ('NOTIFIED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'REVOKED')
  )
);

ALTER TABLE nearby_help_offers
  ADD COLUMN IF NOT EXISTS push_delivery_status VARCHAR(32) NOT NULL DEFAULT 'NOT_ATTEMPTED',
  ADD COLUMN IF NOT EXISTS push_last_error TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_nearby_help_offers_helper
  ON nearby_help_offers (helper_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nearby_help_offers_token
  ON nearby_help_offers (access_token_hash)
  WHERE access_token_hash IS NOT NULL;

-- 5. Secure owner <-> accepted-helper coordination messages (access revoked on end/expire)
CREATE TABLE IF NOT EXISTS nearby_help_messages (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id     UUID        NOT NULL REFERENCES nearby_help_requests(id) ON DELETE CASCADE,
  sender_user_id UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_role    VARCHAR(16) NOT NULL CHECK (sender_role IN ('OWNER', 'HELPER')),
  message        TEXT        NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nearby_help_messages_request_time
  ON nearby_help_messages (request_id, created_at ASC);

-- 6. Audit log for nearby helper notifications, acceptances, and location accesses
CREATE TABLE IF NOT EXISTS nearby_help_audit_logs (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    UUID        NOT NULL REFERENCES nearby_help_requests(id) ON DELETE CASCADE,
  actor_user_id UUID        NULL REFERENCES users(id) ON DELETE SET NULL,
  action        VARCHAR(40) NOT NULL,
  detail        TEXT        NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_nearby_help_audit_action CHECK (
    action IN (
      'REQUEST_CREATED',
      'HELPER_NOTIFIED',
      'VIEWED_ALERT',
      'ACCEPTED',
      'DECLINED',
      'LOCATION_ACCESSED',
      'MESSAGE_SENT',
      'CANCELLED',
      'RESOLVED',
      'EXPIRED',
      'REVOKED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_nearby_help_audit_request
  ON nearby_help_audit_logs (request_id, created_at DESC);

COMMIT;
