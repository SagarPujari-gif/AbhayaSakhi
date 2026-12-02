-- ============================================================
-- Migration: 008_emergency_sos_system.sql
-- Purpose  : Add Emergency SOS event, recipient snapshot,
--            and notification attempt tracking tables.
-- Safety   : Non-destructive additive schema changes only.
-- ============================================================

-- 1. Emergency SOS events
CREATE TABLE IF NOT EXISTS emergency_events (
  id                       UUID             PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key          VARCHAR(120)     NULL,
  status                   VARCHAR(40)      NOT NULL DEFAULT 'CONFIRMATION_PENDING',
  wants_official_112       BOOLEAN          NOT NULL DEFAULT FALSE,
  share_location           BOOLEAN          NOT NULL DEFAULT FALSE,
  location_lat             DOUBLE PRECISION NULL,
  location_lng             DOUBLE PRECISION NULL,
  location_accuracy_meters DOUBLE PRECISION NULL,
  location_label           VARCHAR(160)     NULL,
  note                     TEXT             NULL,
  activated_at             TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  dispatched_at            TIMESTAMPTZ      NULL,
  cancelled_at             TIMESTAMPTZ      NULL,
  resolved_at              TIMESTAMPTZ      NULL,
  created_at               TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ      NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_emergency_event_status CHECK (
    status IN (
      'CONFIRMATION_PENDING',
      'CANCELLED',
      'ACTIVE',
      'NOTIFICATIONS_QUEUED',
      'NOTIFICATIONS_PARTIALLY_DELIVERED',
      'NOTIFICATIONS_DELIVERED',
      'NOTIFICATION_FAILURE',
      'RESOLVED'
    )
  ),
  CONSTRAINT chk_emergency_lat CHECK (
    location_lat IS NULL OR (location_lat >= -90 AND location_lat <= 90)
  ),
  CONSTRAINT chk_emergency_lng CHECK (
    location_lng IS NULL OR (location_lng >= -180 AND location_lng <= 180)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_emergency_events_user_idempotency
  ON emergency_events (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_emergency_events_user_activated
  ON emergency_events (user_id, activated_at DESC);

CREATE INDEX IF NOT EXISTS idx_emergency_events_user_status
  ON emergency_events (user_id, status);

-- 2. Snapshot of explicitly selected eligible recipients per SOS event
CREATE TABLE IF NOT EXISTS emergency_event_recipients (
  id                         UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id                   UUID         NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  user_id                    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trusted_contact_id         UUID         NULL REFERENCES trusted_contacts(id) ON DELETE SET NULL,
  contact_name               VARCHAR(100) NOT NULL,
  relationship               VARCHAR(50)  NULL,
  email                      VARCHAR(255) NOT NULL,
  phone_number               VARCHAR(24)  NULL,
  can_view_location_snapshot BOOLEAN      NOT NULL DEFAULT FALSE,
  channel                    VARCHAR(20)  NOT NULL DEFAULT 'EMAIL',
  delivery_status            VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
  attempt_count              INT          NOT NULL DEFAULT 0,
  last_attempt_at            TIMESTAMPTZ  NULL,
  delivered_at               TIMESTAMPTZ  NULL,
  acknowledged_at            TIMESTAMPTZ  NULL,
  last_error                 TEXT         NULL,
  ack_token_hash             VARCHAR(255) NULL,
  ack_token_expires_at       TIMESTAMPTZ  NULL,
  created_at                 TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at                 TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_recipient_channel CHECK (channel IN ('EMAIL')),
  CONSTRAINT chk_recipient_delivery_status CHECK (
    delivery_status IN (
      'PENDING',
      'QUEUED',
      'SENDING',
      'DELIVERED',
      'FAILED',
      'ACKNOWLEDGED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_emergency_recipients_event
  ON emergency_event_recipients (event_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_emergency_recipients_ack_hash
  ON emergency_event_recipients (ack_token_hash);

-- 3. Per-attempt notification delivery log
CREATE TABLE IF NOT EXISTS emergency_notification_attempts (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id        UUID         NOT NULL REFERENCES emergency_event_recipients(id) ON DELETE CASCADE,
  event_id            UUID         NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  attempt_number      INT          NOT NULL,
  channel             VARCHAR(20)  NOT NULL DEFAULT 'EMAIL',
  status              VARCHAR(20)  NOT NULL,
  provider_message_id VARCHAR(255) NULL,
  error_message       TEXT         NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  completed_at        TIMESTAMPTZ  NULL,

  CONSTRAINT chk_attempt_channel CHECK (channel IN ('EMAIL', 'SMS')),
  CONSTRAINT chk_attempt_status CHECK (status IN ('SENDING', 'DELIVERED', 'FAILED', 'UNAVAILABLE'))
);

CREATE INDEX IF NOT EXISTS idx_emergency_attempts_recipient
  ON emergency_notification_attempts (recipient_id, attempt_number DESC);
