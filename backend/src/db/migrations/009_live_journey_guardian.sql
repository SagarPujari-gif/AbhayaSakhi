-- ============================================================
-- Migration: 009_live_journey_guardian.sql
-- Purpose  : Extend journeys table and add journey_recipients,
--            journey_location_points, journey_check_ins, and
--            journey_notifications for Live Journey Guardian.
-- Safety   : Non-destructive additive changes only.
-- ============================================================

-- 1. Extend existing journeys table cleanly
ALTER TABLE journeys
  ADD COLUMN IF NOT EXISTS title VARCHAR(160) NULL,
  ADD COLUMN IF NOT EXISTS notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS expected_departure_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS share_location BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sharing_state VARCHAR(20) NOT NULL DEFAULT 'OFF',
  ADD COLUMN IF NOT EXISTS share_destination_with_recipients BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS grace_period_minutes INT NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS auto_escalate_on_missed_eta BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_lat DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_lng DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_accuracy_meters DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_location_at TIMESTAMPTZ NULL;

ALTER TABLE journeys
  DROP CONSTRAINT IF EXISTS chk_journey_status,
  DROP CONSTRAINT IF EXISTS chk_journey_sharing_state,
  DROP CONSTRAINT IF EXISTS chk_journey_grace_period,
  DROP CONSTRAINT IF EXISTS chk_journey_last_lat,
  DROP CONSTRAINT IF EXISTS chk_journey_last_lng;

ALTER TABLE journeys
  ADD CONSTRAINT chk_journey_status
    CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'OVERDUE_WARNING', 'ESCALATED', 'COMPLETED', 'CANCELLED')),
  ADD CONSTRAINT chk_journey_sharing_state
    CHECK (sharing_state IN ('OFF', 'LIVE', 'PAUSED', 'STOPPED')),
  ADD CONSTRAINT chk_journey_grace_period
    CHECK (grace_period_minutes BETWEEN 1 AND 60),
  ADD CONSTRAINT chk_journey_last_lat
    CHECK (last_lat IS NULL OR (last_lat >= -90 AND last_lat <= 90)),
  ADD CONSTRAINT chk_journey_last_lng
    CHECK (last_lng IS NULL OR (last_lng >= -180 AND last_lng <= 180));

-- 2. Selected journey recipients & revocable access tokens
CREATE TABLE IF NOT EXISTS journey_recipients (
  id                 UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  journey_id         UUID         NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  user_id            UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trusted_contact_id UUID         NULL REFERENCES trusted_contacts(id) ON DELETE SET NULL,
  contact_name       VARCHAR(100) NOT NULL,
  relationship       VARCHAR(50)  NULL,
  email              VARCHAR(255) NOT NULL,
  can_view_location  BOOLEAN      NOT NULL DEFAULT FALSE,
  access_status      VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
  view_token_hash    VARCHAR(255) NOT NULL,
  last_notified_at   TIMESTAMPTZ  NULL,
  revoked_at         TIMESTAMPTZ  NULL,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_journey_recipient_access CHECK (access_status IN ('ACTIVE', 'REVOKED')),
  CONSTRAINT uq_journey_recipient_email UNIQUE (journey_id, email)
);

CREATE INDEX IF NOT EXISTS idx_journey_recipients_journey ON journey_recipients (journey_id, access_status);
CREATE INDEX IF NOT EXISTS idx_journey_recipients_token ON journey_recipients (view_token_hash);

-- 3. Consented live GPS breadcrumbs (cleared when sharing stopped)
CREATE TABLE IF NOT EXISTS journey_location_points (
  id               UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  journey_id       UUID             NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  user_id          UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat              DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng              DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
  accuracy_meters  DOUBLE PRECISION NULL,
  client_timestamp TIMESTAMPTZ      NULL,
  recorded_at      TIMESTAMPTZ      NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journey_location_points_journey_time
  ON journey_location_points (journey_id, recorded_at DESC);

-- 4. Journey check-ins and status event timeline
CREATE TABLE IF NOT EXISTS journey_check_ins (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  journey_id UUID        NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(30) NOT NULL,
  note       TEXT        NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_journey_checkin_type CHECK (
    event_type IN (
      'CREATED',
      'STARTED',
      'CHECK_IN',
      'ETA_EXTENDED',
      'PAUSED',
      'RESUMED',
      'SHARING_STOPPED',
      'ARRIVAL_CONFIRMED',
      'COMPLETED',
      'CANCELLED',
      'MISSED_ETA_WARNING',
      'ESCALATED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_journey_check_ins_journey
  ON journey_check_ins (journey_id, created_at DESC);

-- 5. Journey notification delivery log
CREATE TABLE IF NOT EXISTS journey_notifications (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  journey_id          UUID         NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  recipient_id        UUID         NULL REFERENCES journey_recipients(id) ON DELETE CASCADE,
  event_type          VARCHAR(40)  NOT NULL,
  recipient_email     VARCHAR(255) NOT NULL,
  status              VARCHAR(20)  NOT NULL CHECK (status IN ('DELIVERED', 'FAILED')),
  provider_message_id VARCHAR(255) NULL,
  error_message       TEXT         NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journey_notifications_journey
  ON journey_notifications (journey_id, created_at DESC);
