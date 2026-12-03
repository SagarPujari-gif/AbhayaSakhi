import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';
import { recordUserActivity } from './workspace.model';

export type LiveJourneyStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'PAUSED'
  | 'OVERDUE_WARNING'
  | 'ESCALATED'
  | 'COMPLETED'
  | 'CANCELLED';

export type SharingState = 'OFF' | 'LIVE' | 'PAUSED' | 'STOPPED';

export type JourneyCheckInType =
  | 'CREATED'
  | 'STARTED'
  | 'CHECK_IN'
  | 'ETA_EXTENDED'
  | 'PAUSED'
  | 'RESUMED'
  | 'SHARING_STOPPED'
  | 'ARRIVAL_CONFIRMED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'MISSED_ETA_WARNING'
  | 'ESCALATED';

export interface LiveJourneyDTO {
  id: string;
  title: string | null;
  originLabel: string | null;
  destinationLabel: string;
  notes: string | null;
  status: LiveJourneyStatus;
  intervalMinutes: number;
  gracePeriodMinutes: number;
  autoEscalateOnMissedEta: boolean;
  shareLocation: boolean;
  sharingState: SharingState;
  shareDestinationWithRecipients: boolean;
  expectedDepartureAt: string;
  startedAt: string;
  estimatedArrivalAt: string;
  nextCheckInAt: string;
  lastCheckInAt: string | null;
  escalatedAt: string | null;
  arrivedAt: string | null;
  endedAt: string | null;
  lastLat: number | null;
  lastLng: number | null;
  lastHeading?: number | null;
  lastAccuracyMeters: number | null;
  lastLocationAt: string | null;
  originLat?: number | null;
  originLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}

export interface JourneyRecipientDTO {
  id: string;
  journeyId: string;
  trustedContactId: string | null;
  contactName: string;
  relationship: string | null;
  email: string;
  canViewLocation: boolean;
  accessStatus: 'ACTIVE' | 'REVOKED';
  lastNotifiedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface JourneyPointDTO {
  id: string;
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  recordedAt: string;
}

export interface JourneyCheckInDTO {
  id: string;
  eventType: JourneyCheckInType;
  note: string | null;
  createdAt: string;
}

export type JourneyNotificationStatus = 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN';

export interface JourneyNotificationDTO {
  id: string;
  recipientId: string | null;
  eventType: string;
  recipientEmail: string;
  status: JourneyNotificationStatus;
  errorMessage: string | null;
  createdAt: string;
}

export interface EligibleJourneyContactDTO {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string;
  emailVerified: boolean;
  invitationStatus: string;
  canViewJourney: boolean;
  canViewLocation: boolean;
}

export interface IneligibleJourneyContactDTO {
  id: string;
  contactName: string;
  relationship: string | null;
  reasons: string[];
}

export const generateJourneyViewToken = (): string => crypto.randomBytes(32).toString('hex');

export const hashJourneyViewToken = (token: string): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`journey-view:${token.trim()}`)
    .digest('hex');

/**
 * Great-circle Haversine distance in meters for coordinate deduplication.
 */
export const haversineMeters = (
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number => {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

interface JourneyRow {
  id: string;
  user_id: string;
  title: string | null;
  origin_label: string | null;
  destination_label: string;
  notes: string | null;
  status: LiveJourneyStatus;
  interval_minutes: number;
  grace_period_minutes: number;
  auto_escalate_on_missed_eta: boolean;
  share_location: boolean;
  sharing_state: SharingState;
  share_destination_with_recipients: boolean;
  expected_departure_at: Date;
  started_at: Date;
  estimated_arrival_at: Date;
  next_check_in_at: Date;
  last_check_in_at: Date | null;
  escalated_at: Date | null;
  arrived_at: Date | null;
  ended_at: Date | null;
  last_lat: number | null;
  last_lng: number | null;
  last_heading: number | null;
  last_accuracy_meters: number | null;
  last_location_at: Date | null;
  origin_lat: number | null;
  origin_lng: number | null;
  destination_lat: number | null;
  destination_lng: number | null;
}

interface RecipientRow {
  id: string;
  journey_id: string;
  user_id: string;
  trusted_contact_id: string | null;
  contact_name: string;
  relationship: string | null;
  email: string;
  can_view_location: boolean;
  access_status: 'ACTIVE' | 'REVOKED';
  last_notified_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

const JOURNEY_COLUMNS = `
  id, user_id, title, origin_label, destination_label, notes, status,
  interval_minutes, grace_period_minutes, auto_escalate_on_missed_eta,
  share_location, sharing_state, share_destination_with_recipients,
  expected_departure_at, started_at, estimated_arrival_at, next_check_in_at,
  last_check_in_at, escalated_at, arrived_at, ended_at,
  last_lat, last_lng, last_heading, last_accuracy_meters, last_location_at,
  origin_lat, origin_lng, destination_lat, destination_lng
`;

const RECIPIENT_COLUMNS = `
  id, journey_id, user_id, trusted_contact_id, contact_name, relationship,
  email, can_view_location, access_status, last_notified_at, revoked_at, created_at
`;

const mapJourneyRow = (row: JourneyRow): LiveJourneyDTO => ({
  id: row.id,
  title: row.title ?? null,
  originLabel: row.origin_label ?? null,
  destinationLabel: row.destination_label,
  notes: row.notes ?? null,
  status: row.status,
  intervalMinutes: row.interval_minutes,
  gracePeriodMinutes: row.grace_period_minutes ?? 10,
  autoEscalateOnMissedEta: Boolean(row.auto_escalate_on_missed_eta),
  shareLocation: Boolean(row.share_location),
  sharingState: row.sharing_state ?? 'OFF',
  shareDestinationWithRecipients: row.share_destination_with_recipients !== false,
  expectedDepartureAt: new Date(row.expected_departure_at).toISOString(),
  startedAt: new Date(row.started_at).toISOString(),
  estimatedArrivalAt: new Date(row.estimated_arrival_at).toISOString(),
  nextCheckInAt: new Date(row.next_check_in_at).toISOString(),
  lastCheckInAt: row.last_check_in_at ? new Date(row.last_check_in_at).toISOString() : null,
  escalatedAt: row.escalated_at ? new Date(row.escalated_at).toISOString() : null,
  arrivedAt: row.arrived_at ? new Date(row.arrived_at).toISOString() : null,
  endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
  lastLat: row.last_lat ?? null,
  lastLng: row.last_lng ?? null,
  lastHeading: row.last_heading ?? null,
  lastAccuracyMeters: row.last_accuracy_meters ?? null,
  lastLocationAt: row.last_location_at ? new Date(row.last_location_at).toISOString() : null,
  originLat: row.origin_lat ?? null,
  originLng: row.origin_lng ?? null,
  destinationLat: row.destination_lat ?? null,
  destinationLng: row.destination_lng ?? null,
});

const mapRecipientRow = (row: RecipientRow): JourneyRecipientDTO => ({
  id: row.id,
  journeyId: row.journey_id,
  trustedContactId: row.trusted_contact_id ?? null,
  contactName: row.contact_name,
  relationship: row.relationship ?? null,
  email: row.email,
  canViewLocation: Boolean(row.can_view_location),
  accessStatus: row.access_status,
  lastNotifiedAt: row.last_notified_at ? new Date(row.last_notified_at).toISOString() : null,
  revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
  createdAt: new Date(row.created_at).toISOString(),
});

// -----------------------------------------------------------------
// Eligible Contacts for Journey Sharing
// -----------------------------------------------------------------

export const getJourneyEligibleContacts = async (userId: string) => {
  const res = await pool.query<{
    id: string;
    contact_name: string;
    relationship: string | null;
    email: string | null;
    email_verified: boolean;
    invitation_status: string;
    can_view_journey: boolean;
    can_view_location: boolean;
  }>(
    `SELECT id, contact_name, relationship, email, email_verified,
            invitation_status, can_view_journey, can_view_location
     FROM trusted_contacts
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );

  const eligibleContacts: EligibleJourneyContactDTO[] = [];
  const ineligibleContacts: IneligibleJourneyContactDTO[] = [];

  for (const row of res.rows) {
    const reasons: string[] = [];
    if (!row.email) reasons.push('No email address configured');
    if (!row.email_verified) reasons.push('Email ownership not verified via OTP');
    if (row.invitation_status !== 'ACCEPTED') {
      reasons.push(`Consent invitation not accepted (${row.invitation_status})`);
    }
    if (!row.can_view_journey) reasons.push('Journey updates permission disabled');

    if (reasons.length === 0 && row.email) {
      eligibleContacts.push({
        id: row.id,
        contactName: row.contact_name,
        relationship: row.relationship,
        email: row.email,
        emailVerified: true,
        invitationStatus: row.invitation_status,
        canViewJourney: true,
        canViewLocation: Boolean(row.can_view_location),
      });
    } else {
      ineligibleContacts.push({
        id: row.id,
        contactName: row.contact_name,
        relationship: row.relationship,
        reasons,
      });
    }
  }

  return { eligibleContacts, ineligibleContacts };
};

// -----------------------------------------------------------------
// Create, Start, List & Inspect Journeys
// -----------------------------------------------------------------

export const createLiveJourney = async (
  userId: string,
  params: {
    title?: string | null;
    originLabel?: string | null;
    destinationLabel: string;
    notes?: string | null;
    expectedDepartureAt: Date;
    estimatedArrivalAt: Date;
    originLat?: number | null;
    originLng?: number | null;
    destinationLat?: number | null;
    destinationLng?: number | null;
    intervalMinutes: number;
    gracePeriodMinutes: number;
    autoEscalateOnMissedEta: boolean;
    shareLocation: boolean;
    shareDestinationWithRecipients: boolean;
    selectedContactIds: string[];
    mode: 'DRAFT' | 'ACTIVE';
  }
): Promise<
  | {
      success: true;
      journey: LiveJourneyDTO;
      recipients: JourneyRecipientDTO[];
      rawTokensByRecipientId: Record<string, string>;
    }
  | { success: false; code: 'ACTIVE_EXISTS' | 'INELIGIBLE_CONTACT' | 'INVALID_TIME'; error: string }
> => {
  if (params.estimatedArrivalAt.getTime() <= params.expectedDepartureAt.getTime()) {
    return {
      success: false,
      code: 'INVALID_TIME',
      error: 'Estimated arrival time must be after departure time.',
    };
  }
  if (params.estimatedArrivalAt.getTime() <= Date.now()) {
    return {
      success: false,
      code: 'INVALID_TIME',
      error: 'Estimated arrival time must be in the future.',
    };
  }

  const uniqueIds = Array.from(new Set(params.selectedContactIds));
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const activeRes = await client.query<{ id: string }>(
      `SELECT id FROM journeys
       WHERE user_id = $1 AND status NOT IN ('COMPLETED', 'CANCELLED')
       LIMIT 1
       FOR UPDATE`,
      [userId]
    );
    if (activeRes.rows.length > 0) {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'ACTIVE_EXISTS',
        error: 'You already have an active or draft journey. Complete or cancel it first.',
      };
    }

    // Revalidate selected recipients strictly in PostgreSQL
    const validContacts: {
      id: string;
      contact_name: string;
      relationship: string | null;
      email: string;
      can_view_location: boolean;
    }[] = [];

    if (uniqueIds.length > 0) {
      const contactsRes = await client.query<{
        id: string;
        contact_name: string;
        relationship: string | null;
        email: string | null;
        email_verified: boolean;
        invitation_status: string;
        can_view_journey: boolean;
        can_view_location: boolean;
      }>(
        `SELECT id, contact_name, relationship, email, email_verified,
                invitation_status, can_view_journey, can_view_location
         FROM trusted_contacts
         WHERE user_id = $1 AND id = ANY($2::uuid[])
         FOR SHARE`,
        [userId, uniqueIds]
      );

      if (contactsRes.rows.length !== uniqueIds.length) {
        await client.query('ROLLBACK');
        return {
          success: false,
          code: 'INELIGIBLE_CONTACT',
          error: 'One or more selected contacts were not found.',
        };
      }

      for (const row of contactsRes.rows) {
        if (
          !row.email ||
          !row.email_verified ||
          row.invitation_status !== 'ACCEPTED' ||
          !row.can_view_journey
        ) {
          await client.query('ROLLBACK');
          return {
            success: false,
            code: 'INELIGIBLE_CONTACT',
            error: `Contact "${row.contact_name}" is not eligible for journey sharing (must be email verified, invitation accepted, and journey-permitted).`,
          };
        }
        validContacts.push({
          id: row.id,
          contact_name: row.contact_name,
          relationship: row.relationship,
          email: row.email,
          can_view_location: Boolean(row.can_view_location),
        });
      }
    }

    const sharingState: SharingState =
      params.mode === 'ACTIVE' && params.shareLocation ? 'LIVE' : 'OFF';

    const inserted = await client.query<JourneyRow>(
      `INSERT INTO journeys (
         user_id, title, origin_label, destination_label, notes, status,
         interval_minutes, grace_period_minutes, auto_escalate_on_missed_eta,
         share_location, sharing_state, share_destination_with_recipients,
         expected_departure_at, started_at, estimated_arrival_at, next_check_in_at,
         origin_lat, origin_lng, destination_lat, destination_lng
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7::int, $8::int, $9,
         $10, $11, $12,
         $13, NOW(), $14, NOW() + make_interval(mins => $7::int),
         $15, $16, $17, $18
       )
       RETURNING ${JOURNEY_COLUMNS}`,
      [
        userId,
        params.title ? params.title.trim() : null,
        params.originLabel ? params.originLabel.trim() : null,
        params.destinationLabel.trim(),
        params.notes ? params.notes.trim() : null,
        params.mode,
        params.intervalMinutes,
        params.gracePeriodMinutes,
        params.autoEscalateOnMissedEta,
        params.shareLocation,
        sharingState,
        params.shareDestinationWithRecipients,
        params.expectedDepartureAt,
        params.estimatedArrivalAt,
        params.originLat ?? null,
        params.originLng ?? null,
        params.destinationLat ?? null,
        params.destinationLng ?? null,
      ]
    );

    const journeyRow = inserted.rows[0];
    const recipients: JourneyRecipientDTO[] = [];
    const rawTokensByRecipientId: Record<string, string> = {};

    for (const c of validContacts) {
      const rawToken = generateJourneyViewToken();
      const tokenHash = hashJourneyViewToken(rawToken);
      const recRes = await client.query<RecipientRow>(
        `INSERT INTO journey_recipients (
           journey_id, user_id, trusted_contact_id, contact_name,
           relationship, email, can_view_location, access_status, view_token_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8)
         RETURNING ${RECIPIENT_COLUMNS}`,
        [
          journeyRow.id,
          userId,
          c.id,
          c.contact_name,
          c.relationship,
          c.email,
          c.can_view_location,
          tokenHash,
        ]
      );
      const mapped = mapRecipientRow(recRes.rows[0]);
      await client.query(
        `INSERT INTO journey_recipient_tokens (recipient_id, journey_id, token_hash)
         VALUES ($1, $2, $3)`,
        [mapped.id, journeyRow.id, tokenHash]
      );
      recipients.push(mapped);
      rawTokensByRecipientId[mapped.id] = rawToken;
    }

    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, $3, $4)`,
      [
        journeyRow.id,
        userId,
        params.mode === 'ACTIVE' ? 'STARTED' : 'CREATED',
        `${journeyRow.destination_label} (${recipients.length} recipient${
          recipients.length === 1 ? '' : 's'
        })`,
      ]
    );

    await client.query('COMMIT');

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: params.mode === 'ACTIVE' ? 'Live journey started' : 'Journey plan saved',
      detail: `${journeyRow.destination_label} • Location sharing: ${sharingState}`,
    });

    return {
      success: true,
      journey: mapJourneyRow(journeyRow),
      recipients,
      rawTokensByRecipientId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const startDraftJourney = async (userId: string, journeyId: string) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Journey not found' };
    }
    const row = res.rows[0];
    if (row.status !== 'DRAFT') {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'INVALID_STATE' as const,
        error: `Journey is currently ${row.status}. Only DRAFT journeys can be started.`,
      };
    }

    const nextSharing: SharingState = row.share_location ? 'LIVE' : 'OFF';
    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET status = 'ACTIVE',
           sharing_state = $1,
           started_at = NOW(),
           next_check_in_at = NOW() + make_interval(mins => interval_minutes),
           updated_at = NOW()
       WHERE id = $2
       RETURNING ${JOURNEY_COLUMNS}`,
      [nextSharing, journeyId]
    );

    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, 'STARTED', 'Draft journey started')`,
      [journeyId, userId]
    );

    // Rotate fresh tokens for email notification dispatch
    const recRes = await client.query<RecipientRow>(
      `SELECT ${RECIPIENT_COLUMNS} FROM journey_recipients WHERE journey_id = $1 AND access_status = 'ACTIVE'`,
      [journeyId]
    );
    const rawTokensByRecipientId: Record<string, string> = {};
    for (const r of recRes.rows) {
      const raw = generateJourneyViewToken();
      const tHash = hashJourneyViewToken(raw);
      await client.query(`UPDATE journey_recipients SET view_token_hash = $1 WHERE id = $2`, [
        tHash,
        r.id,
      ]);
      await client.query(
        `INSERT INTO journey_recipient_tokens (recipient_id, journey_id, token_hash)
         VALUES ($1, $2, $3)`,
        [r.id, journeyId, tHash]
      );
      rawTokensByRecipientId[r.id] = raw;
    }

    await client.query('COMMIT');
    return {
      success: true as const,
      journey: mapJourneyRow(updated.rows[0]),
      recipients: recRes.rows.map(mapRecipientRow),
      rawTokensByRecipientId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const listUserLiveJourneys = async (userId: string) => {
  const res = await pool.query<JourneyRow>(
    `SELECT ${JOURNEY_COLUMNS}
     FROM journeys
     WHERE user_id = $1
     ORDER BY started_at DESC
     LIMIT 25`,
    [userId]
  );

  const mapped = res.rows.map(mapJourneyRow);
  const currentJourney =
    mapped.find((j) => j.status !== 'COMPLETED' && j.status !== 'CANCELLED') ?? null;
  const history = mapped.filter((j) => j.status === 'COMPLETED' || j.status === 'CANCELLED');

  return { currentJourney, history };
};

export const getJourneyDetailsForOwner = async (userId: string, journeyId: string) => {
  const jRes = await pool.query<JourneyRow>(
    `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [journeyId, userId]
  );
  if (jRes.rows.length === 0) return null;

  const journey = mapJourneyRow(jRes.rows[0]);
  const exposePoints = journey.shareLocation && journey.sharingState !== 'STOPPED';

  const [recRes, ciRes, notifRes, ptsRes] = await Promise.all([
    pool.query<RecipientRow>(
      `SELECT ${RECIPIENT_COLUMNS} FROM journey_recipients WHERE journey_id = $1 ORDER BY created_at ASC`,
      [journeyId]
    ),
    pool.query<{ id: string; event_type: JourneyCheckInType; note: string | null; created_at: Date }>(
      `SELECT id, event_type, note, created_at FROM journey_check_ins WHERE journey_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [journeyId]
    ),
    pool.query<{
      id: string;
      recipient_id: string | null;
      event_type: string;
      recipient_email: string;
      status: JourneyNotificationStatus;
      error_message: string | null;
      created_at: Date;
    }>(
      `SELECT id, recipient_id, event_type, recipient_email, status, error_message, created_at
       FROM journey_notifications WHERE journey_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [journeyId]
    ),
    exposePoints
      ? pool.query<{ id: string; lat: number; lng: number; accuracy_meters: number | null; recorded_at: Date }>(
          `SELECT id, lat, lng, accuracy_meters, recorded_at
           FROM journey_location_points WHERE journey_id = $1 ORDER BY recorded_at ASC LIMIT 200`,
          [journeyId]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  return {
    journey,
    recipients: recRes.rows.map(mapRecipientRow),
    checkIns: ciRes.rows.map((c) => ({
      id: c.id,
      eventType: c.event_type,
      note: c.note,
      createdAt: new Date(c.created_at).toISOString(),
    })),
    notifications: notifRes.rows.map((n) => ({
      id: n.id,
      recipientId: n.recipient_id,
      eventType: n.event_type,
      recipientEmail: n.recipient_email,
      status: n.status,
      errorMessage: n.error_message,
      createdAt: new Date(n.created_at).toISOString(),
    })),
    points: ptsRes.rows.map((p) => ({
      id: p.id,
      lat: p.lat,
      lng: p.lng,
      accuracyMeters: p.accuracy_meters,
      recordedAt: new Date(p.recorded_at).toISOString(),
    })),
  };
};

// -----------------------------------------------------------------
// GPS Location Updates (Consent-Enforced + Deduplicated)
// -----------------------------------------------------------------

export const saveJourneyLocationPoint = async (
  userId: string,
  journeyId: string,
  params: {
    lat: number;
    lng: number;
    heading?: number | null;
    accuracyMeters?: number | null;
    clientTimestamp?: Date | null;
  }
): Promise<
  | { success: true; deduplicated: boolean; journey: LiveJourneyDTO; point?: JourneyPointDTO }
  | { success: false; code: 'NOT_FOUND' | 'SHARING_NOT_LIVE'; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Journey not found' };
    }

    const row = res.rows[0];
    if (row.status === 'COMPLETED' || row.status === 'CANCELLED' || row.status === 'DRAFT') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'SHARING_NOT_LIVE',
        error: `Cannot record location while journey status is ${row.status}.`,
      };
    }

    if (!row.share_location || row.sharing_state !== 'LIVE') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'SHARING_NOT_LIVE',
        error: `Location sharing is currently ${row.sharing_state}. Enable live sharing to send coordinates.`,
      };
    }

    // Deduplicate redundant updates (< 15m and < 15s since last point)
    if (row.last_lat !== null && row.last_lng !== null && row.last_location_at !== null) {
      const dist = haversineMeters(row.last_lat, row.last_lng, params.lat, params.lng);
      const elapsedSec = (Date.now() - new Date(row.last_location_at).getTime()) / 1000;
      if (dist < 15 && elapsedSec < 15) {
        await client.query('COMMIT');
        return { success: true, deduplicated: true, journey: mapJourneyRow(row) };
      }
    }

    const ptRes = await client.query<{
      id: string;
      lat: number;
      lng: number;
      accuracy_meters: number | null;
      recorded_at: Date;
    }>(
      `INSERT INTO journey_location_points (journey_id, user_id, lat, lng, accuracy_meters, client_timestamp)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, lat, lng, accuracy_meters, recorded_at`,
      [
        journeyId,
        userId,
        params.lat,
        params.lng,
        params.accuracyMeters ?? null,
        params.clientTimestamp ?? null,
      ]
    );

    const validHeading =
      typeof params.heading === 'number' &&
      Number.isFinite(params.heading) &&
      params.heading >= 0 &&
      params.heading <= 360
        ? params.heading
        : null;

    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET last_lat = $1,
           last_lng = $2,
           last_heading = $3,
           last_accuracy_meters = $4,
           last_location_at = NOW(),
           updated_at = NOW()
       WHERE id = $5
       RETURNING ${JOURNEY_COLUMNS}`,
      [params.lat, params.lng, validHeading, params.accuracyMeters ?? null, journeyId]
    );

    await client.query('COMMIT');
    return {
      success: true,
      deduplicated: false,
      journey: mapJourneyRow(updated.rows[0]),
      point: {
        id: ptRes.rows[0].id,
        lat: ptRes.rows[0].lat,
        lng: ptRes.rows[0].lng,
        accuracyMeters: ptRes.rows[0].accuracy_meters,
        recordedAt: new Date(ptRes.rows[0].recorded_at).toISOString(),
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Sharing Controls (Pause, Resume, Stop Permanently)
// -----------------------------------------------------------------

export const updateJourneySharingControl = async (
  userId: string,
  journeyId: string,
  action: 'PAUSE' | 'RESUME' | 'STOP'
) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Journey not found' };
    }

    const row = res.rows[0];
    if (row.status === 'COMPLETED' || row.status === 'CANCELLED') {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'INVALID_STATE' as const,
        error: `Cannot alter sharing on a ${row.status.toLowerCase()} journey.`,
      };
    }

    if (action === 'RESUME' && row.sharing_state === 'STOPPED') {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'INVALID_STATE' as const,
        error: 'Location sharing was permanently stopped for this journey.',
      };
    }

    let updated: JourneyRow;
    let checkInEvent: JourneyCheckInType;

    if (action === 'STOP') {
      const u = await client.query<JourneyRow>(
        `UPDATE journeys
         SET share_location = FALSE,
             sharing_state = 'STOPPED',
             last_lat = NULL,
             last_lng = NULL,
             last_heading = NULL,
             last_accuracy_meters = NULL,
             last_location_at = NULL,
             updated_at = NOW()
         WHERE id = $1
         RETURNING ${JOURNEY_COLUMNS}`,
        [journeyId]
      );
      await client.query(`DELETE FROM journey_location_points WHERE journey_id = $1`, [journeyId]);
      updated = u.rows[0];
      checkInEvent = 'SHARING_STOPPED';
    } else if (action === 'PAUSE') {
      const u = await client.query<JourneyRow>(
        `UPDATE journeys SET sharing_state = 'PAUSED', updated_at = NOW()
         WHERE id = $1 RETURNING ${JOURNEY_COLUMNS}`,
        [journeyId]
      );
      updated = u.rows[0];
      checkInEvent = 'PAUSED';
    } else {
      const u = await client.query<JourneyRow>(
        `UPDATE journeys SET share_location = TRUE, sharing_state = 'LIVE', updated_at = NOW()
         WHERE id = $1 RETURNING ${JOURNEY_COLUMNS}`,
        [journeyId]
      );
      updated = u.rows[0];
      checkInEvent = 'RESUMED';
    }

    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, $3, $4)`,
      [journeyId, userId, checkInEvent, `Sharing control: ${action}`]
    );

    await client.query('COMMIT');

    await recordUserActivity({
      userId,
      category: 'PRIVACY',
      title: `Journey location sharing ${action.toLowerCase()}`,
      detail: updated.destination_label,
    });

    return { success: true as const, journey: mapJourneyRow(updated) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Check-In, ETA Extension, Completion & Cancellation
// -----------------------------------------------------------------

export const recordLiveCheckIn = async (userId: string, journeyId: string, note?: string) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'Journey not found' };
    }
    if (['COMPLETED', 'CANCELLED', 'DRAFT'].includes(res.rows[0].status)) {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'Check-ins are only valid on an active journey.' };
    }

    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET last_check_in_at = NOW(),
           next_check_in_at = NOW() + make_interval(mins => interval_minutes),
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${JOURNEY_COLUMNS}`,
      [journeyId]
    );
    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, 'CHECK_IN', $3)`,
      [journeyId, userId, note ? note.trim() : 'Manual safety check-in confirmed']
    );
    await client.query('COMMIT');

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: 'Journey safety check-in confirmed',
      detail: updated.rows[0].destination_label,
    });

    return { success: true as const, journey: mapJourneyRow(updated.rows[0]) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const extendJourneyEta = async (
  userId: string,
  journeyId: string,
  newEstimatedArrivalAt: Date,
  note?: string
) => {
  if (newEstimatedArrivalAt.getTime() <= Date.now()) {
    return {
      success: false as const,
      code: 'INVALID_TIME' as const,
      error: 'New estimated arrival time must be in the future.',
    };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Journey not found' };
    }
    if (['COMPLETED', 'CANCELLED'].includes(res.rows[0].status)) {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'INVALID_STATE' as const,
        error: 'Cannot extend ETA on a completed or cancelled journey.',
      };
    }

    const nextStatus: LiveJourneyStatus =
      res.rows[0].status === 'OVERDUE_WARNING' || res.rows[0].status === 'ESCALATED'
        ? 'ACTIVE'
        : res.rows[0].status;

    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET estimated_arrival_at = $1,
           status = $2,
           updated_at = NOW()
       WHERE id = $3
       RETURNING ${JOURNEY_COLUMNS}`,
      [newEstimatedArrivalAt, nextStatus, journeyId]
    );
    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, 'ETA_EXTENDED', $3)`,
      [
        journeyId,
        userId,
        note ? note.trim() : `ETA updated to ${newEstimatedArrivalAt.toISOString()}`,
      ]
    );
    await client.query('COMMIT');

    return { success: true as const, journey: mapJourneyRow(updated.rows[0]) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const finishLiveJourney = async (
  userId: string,
  journeyId: string,
  outcome: 'COMPLETED' | 'CANCELLED',
  confirmArrival = false
) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Journey not found' };
    }
    if (res.rows[0].status === 'COMPLETED' || res.rows[0].status === 'CANCELLED') {
      await client.query('COMMIT');
      return { success: true as const, alreadyFinished: true, journey: mapJourneyRow(res.rows[0]) };
    }

    const arrivedAt = outcome === 'COMPLETED' || confirmArrival ? new Date() : null;
    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET status = $1,
           sharing_state = 'STOPPED',
           share_location = FALSE,
           last_lat = NULL,
           last_lng = NULL,
           last_heading = NULL,
           last_accuracy_meters = NULL,
           last_location_at = NULL,
           arrived_at = COALESCE(arrived_at, $2),
           ended_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING ${JOURNEY_COLUMNS}`,
      [outcome, arrivedAt, journeyId]
    );

    await client.query(`DELETE FROM journey_location_points WHERE journey_id = $1`, [journeyId]);

    if (confirmArrival && outcome === 'COMPLETED') {
      await client.query(
        `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
         VALUES ($1, $2, 'ARRIVAL_CONFIRMED', 'Safe arrival confirmed')`,
        [journeyId, userId]
      );
    }

    await client.query(
      `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
       VALUES ($1, $2, $3, $4)`,
      [
        journeyId,
        userId,
        outcome,
        outcome === 'COMPLETED' ? 'Journey completed safely' : 'Journey cancelled by user',
      ]
    );

    await client.query('COMMIT');

    await recordUserActivity({
      userId,
      category: 'JOURNEY',
      title: outcome === 'COMPLETED' ? 'Journey completed safely' : 'Journey cancelled',
      detail: updated.rows[0].destination_label,
    });

    return { success: true as const, alreadyFinished: false, journey: mapJourneyRow(updated.rows[0]) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Recipient Add / Revoke / Notification Persistence
// -----------------------------------------------------------------

export const addEligibleRecipientToJourney = async (
  userId: string,
  journeyId: string,
  trustedContactId: string
) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const jRes = await client.query<JourneyRow>(
      `SELECT ${JOURNEY_COLUMNS} FROM journeys WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [journeyId, userId]
    );
    if (jRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Journey not found' };
    }
    if (['COMPLETED', 'CANCELLED'].includes(jRes.rows[0].status)) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'INVALID_STATE' as const, error: 'Journey has ended.' };
    }

    const cRes = await client.query<{
      id: string;
      contact_name: string;
      relationship: string | null;
      email: string | null;
      email_verified: boolean;
      invitation_status: string;
      can_view_journey: boolean;
      can_view_location: boolean;
    }>(
      `SELECT id, contact_name, relationship, email, email_verified,
              invitation_status, can_view_journey, can_view_location
       FROM trusted_contacts WHERE id = $1 AND user_id = $2`,
      [trustedContactId, userId]
    );

    if (cRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, code: 'NOT_FOUND' as const, error: 'Contact not found' };
    }

    const c = cRes.rows[0];
    if (!c.email || !c.email_verified || c.invitation_status !== 'ACCEPTED' || !c.can_view_journey) {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'INELIGIBLE' as const,
        error: 'Selected contact must be email-verified, consent-accepted, and journey-permitted.',
      };
    }

    const rawToken = generateJourneyViewToken();
    const tokenHash = hashJourneyViewToken(rawToken);

    const upRes = await client.query<RecipientRow>(
      `INSERT INTO journey_recipients (
         journey_id, user_id, trusted_contact_id, contact_name,
         relationship, email, can_view_location, access_status, view_token_hash
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8)
       ON CONFLICT (journey_id, email) DO UPDATE
         SET access_status = 'ACTIVE',
             revoked_at = NULL,
             can_view_location = EXCLUDED.can_view_location,
             view_token_hash = EXCLUDED.view_token_hash
       RETURNING ${RECIPIENT_COLUMNS}`,
      [journeyId, userId, c.id, c.contact_name, c.relationship, c.email, Boolean(c.can_view_location), tokenHash]
    );

    await client.query(
      `INSERT INTO journey_recipient_tokens (recipient_id, journey_id, token_hash)
       VALUES ($1, $2, $3)`,
      [upRes.rows[0].id, journeyId, tokenHash]
    );

    await client.query('COMMIT');
    return {
      success: true as const,
      journey: mapJourneyRow(jRes.rows[0]),
      recipient: mapRecipientRow(upRes.rows[0]),
      rawToken,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const mintTokensForJourneyRecipients = async (
  journeyId: string,
  recipients: JourneyRecipientDTO[]
): Promise<Record<string, string>> => {
  const result: Record<string, string> = {};
  if (recipients.length === 0) return result;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const r of recipients) {
      if (r.accessStatus !== 'ACTIVE') continue;
      const raw = generateJourneyViewToken();
      const tHash = hashJourneyViewToken(raw);
      await client.query(
        `INSERT INTO journey_recipient_tokens (recipient_id, journey_id, token_hash)
         VALUES ($1, $2, $3)`,
        [r.id, journeyId, tHash]
      );
      result[r.id] = raw;
    }
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const revokeJourneyRecipientAccess = async (
  userId: string,
  journeyId: string,
  recipientId: string
) => {
  const res = await pool.query<RecipientRow>(
    `UPDATE journey_recipients
     SET access_status = 'REVOKED',
         revoked_at = NOW()
     WHERE id = $1 AND journey_id = $2 AND user_id = $3
     RETURNING ${RECIPIENT_COLUMNS}`,
    [recipientId, journeyId, userId]
  );

  if (res.rows.length === 0) return null;

  await pool.query(
    `UPDATE journey_recipient_tokens
     SET revoked_at = NOW()
     WHERE recipient_id = $1 AND journey_id = $2 AND revoked_at IS NULL`,
    [recipientId, journeyId]
  );

  await recordUserActivity({
    userId,
    category: 'PRIVACY',
    title: 'Revoked journey recipient access',
    detail: res.rows[0].contact_name,
  });

  return mapRecipientRow(res.rows[0]);
};

export const stopAllUserJourneySharing = async (userId: string): Promise<LiveJourneyDTO[]> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<JourneyRow>(
      `UPDATE journeys
       SET share_location = FALSE,
           sharing_state = 'STOPPED',
           last_lat = NULL,
           last_lng = NULL,
           last_heading = NULL,
           last_accuracy_meters = NULL,
           last_location_at = NULL,
           updated_at = NOW()
       WHERE user_id = $1
         AND status NOT IN ('COMPLETED', 'CANCELLED')
         AND (sharing_state IN ('LIVE', 'PAUSED') OR share_location = TRUE)
       RETURNING ${JOURNEY_COLUMNS}`,
      [userId]
    );

    if (updated.rows.length > 0) {
      const ids = updated.rows.map((r) => r.id);
      await client.query(
        `DELETE FROM journey_location_points WHERE journey_id = ANY($1::uuid[])`,
        [ids]
      );
      for (const j of updated.rows) {
        await client.query(
          `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
           VALUES ($1, $2, 'SHARING_STOPPED', 'All active location sharing stopped from Privacy Controls')`,
          [j.id, userId]
        );
      }
    }

    await client.query('COMMIT');
    return updated.rows.map(mapJourneyRow);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const getActiveJourneyRecipients = async (journeyId: string): Promise<JourneyRecipientDTO[]> => {
  const res = await pool.query<RecipientRow>(
    `SELECT ${RECIPIENT_COLUMNS}
     FROM journey_recipients
     WHERE journey_id = $1 AND access_status = 'ACTIVE'`,
    [journeyId]
  );
  return res.rows.map(mapRecipientRow);
};

export const recordJourneyNotificationLog = async (params: {
  journeyId: string;
  recipientId: string | null;
  eventType: string;
  recipientEmail: string;
  success: boolean;
  status?: JourneyNotificationStatus;
  messageId?: string;
  errorMessage?: string;
}) => {
  const persistedStatus: JourneyNotificationStatus =
    params.status ?? (params.success ? 'ACCEPTED' : 'FAILED');

  await pool.query(
    `INSERT INTO journey_notifications (
       journey_id, recipient_id, event_type, recipient_email, status, provider_message_id, error_message
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      params.journeyId,
      params.recipientId,
      params.eventType,
      params.recipientEmail,
      persistedStatus,
      params.messageId ?? null,
      params.errorMessage ?? null,
    ]
  );
  // last_notified_at records the most recent provider-accepted submission timestamp (not confirmed inbox delivery)
  if ((persistedStatus === 'ACCEPTED' || persistedStatus === 'DELIVERED') && params.recipientId) {
    await pool.query(`UPDATE journey_recipients SET last_notified_at = NOW() WHERE id = $1`, [
      params.recipientId,
    ]);
  }
};

// -----------------------------------------------------------------
// Missed Arrival Warning & Escalation Evaluation
// -----------------------------------------------------------------

export const evaluateOverdueAndEscalation = async (
  onlyJourneyId?: string
): Promise<{
  warnedJourneys: { journeyId: string; userId: string; journey: LiveJourneyDTO }[];
  escalatedJourneys: {
    journeyId: string;
    userId: string;
    journey: LiveJourneyDTO;
    recipients: JourneyRecipientDTO[];
  }[];
}> => {
  const client = await pool.connect();
  const warnedJourneys: { journeyId: string; userId: string; journey: LiveJourneyDTO }[] = [];
  const escalatedJourneys: {
    journeyId: string;
    userId: string;
    journey: LiveJourneyDTO;
    recipients: JourneyRecipientDTO[];
  }[] = [];

  try {
    await client.query('BEGIN');

    // 1. Mark overdue ACTIVE/PAUSED journeys as OVERDUE_WARNING
    const filterSql = onlyJourneyId ? `AND id = $1` : ``;
    const filterVals = onlyJourneyId ? [onlyJourneyId] : [];

    const warnRes = await client.query<JourneyRow>(
      `UPDATE journeys
       SET status = 'OVERDUE_WARNING', updated_at = NOW()
       WHERE status IN ('ACTIVE', 'PAUSED')
         AND NOW() > estimated_arrival_at
         ${filterSql}
       RETURNING ${JOURNEY_COLUMNS}`,
      filterVals
    );

    for (const w of warnRes.rows) {
      await client.query(
        `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
         VALUES ($1, $2, 'MISSED_ETA_WARNING', 'Estimated arrival time passed without arrival confirmation')`,
        [w.id, w.user_id]
      );
      warnedJourneys.push({ journeyId: w.id, userId: w.user_id, journey: mapJourneyRow(w) });
    }

    // 2. Escalate OVERDUE_WARNING journeys past grace_period_minutes when opted in
    const escRes = await client.query<JourneyRow>(
      `UPDATE journeys
       SET status = 'ESCALATED', escalated_at = NOW(), updated_at = NOW()
       WHERE status = 'OVERDUE_WARNING'
         AND auto_escalate_on_missed_eta = TRUE
         AND escalated_at IS NULL
         AND NOW() > estimated_arrival_at + make_interval(mins => grace_period_minutes)
         ${filterSql}
       RETURNING ${JOURNEY_COLUMNS}`,
      filterVals
    );

    for (const e of escRes.rows) {
      await client.query(
        `INSERT INTO journey_check_ins (journey_id, user_id, event_type, note)
         VALUES ($1, $2, 'ESCALATED', 'Grace period elapsed; notifying selected authorized contacts')`,
        [e.id, e.user_id]
      );
      const rRes = await client.query<RecipientRow>(
        `SELECT ${RECIPIENT_COLUMNS} FROM journey_recipients
         WHERE journey_id = $1 AND access_status = 'ACTIVE'`,
        [e.id]
      );
      escalatedJourneys.push({
        journeyId: e.id,
        userId: e.user_id,
        journey: mapJourneyRow(e),
        recipients: rRes.rows.map(mapRecipientRow),
      });
    }

    await client.query('COMMIT');
    return { warnedJourneys, escalatedJourneys };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Authorized Recipient Live-View Lookup (Token-Authenticated)
// -----------------------------------------------------------------

export const getRecipientLiveJourneyView = async (rawToken: string) => {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32) {
    return { authorized: false as const, status: 400, error: 'Invalid journey access link.' };
  }

  const tokenHash = hashJourneyViewToken(trimmed);
  const res = await pool.query<{
    recipient_id: string;
    journey_id: string;
    contact_name: string;
    can_view_location: boolean;
    access_status: 'ACTIVE' | 'REVOKED';
    owner_name: string;
    title: string | null;
    origin_label: string | null;
    destination_label: string;
    status: LiveJourneyStatus;
    share_location: boolean;
    sharing_state: SharingState;
    share_destination_with_recipients: boolean;
    started_at: Date;
    estimated_arrival_at: Date;
    last_check_in_at: Date | null;
    arrived_at: Date | null;
    ended_at: Date | null;
    last_lat: number | null;
    last_lng: number | null;
    last_heading: number | null;
    last_accuracy_meters: number | null;
    last_location_at: Date | null;
    origin_lat: number | null;
    origin_lng: number | null;
    destination_lat: number | null;
    destination_lng: number | null;
    token_revoked_at: Date | null;
  }>(
    `SELECT jr.id AS recipient_id, jr.journey_id, jr.contact_name,
            jr.can_view_location, jr.access_status,
            u.full_name AS owner_name,
            j.title, j.origin_label, j.destination_label, j.status,
            j.share_location, j.sharing_state, j.share_destination_with_recipients,
            j.started_at, j.estimated_arrival_at, j.last_check_in_at,
            j.arrived_at, j.ended_at,
            j.last_lat, j.last_lng, j.last_heading, j.last_accuracy_meters, j.last_location_at,
            j.origin_lat, j.origin_lng, j.destination_lat, j.destination_lng,
            jrt.revoked_at AS token_revoked_at
     FROM journey_recipients jr
     JOIN journeys j ON j.id = jr.journey_id
     JOIN users u ON u.id = jr.user_id
     LEFT JOIN journey_recipient_tokens jrt
       ON jrt.recipient_id = jr.id AND jrt.token_hash = $1
     WHERE jr.view_token_hash = $1 OR jrt.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  if (res.rows.length === 0) {
    return {
      authorized: false as const,
      status: 404,
      error: 'This journey view link is invalid or unavailable.',
    };
  }

  const row = res.rows[0];
  if (row.access_status === 'REVOKED' || row.token_revoked_at !== null) {
    return {
      authorized: false as const,
      status: 403,
      error: 'Access to this journey was revoked by the journey owner.',
    };
  }

  const allowLocation =
    Boolean(row.can_view_location) &&
    Boolean(row.share_location) &&
    (row.sharing_state === 'LIVE' || row.sharing_state === 'PAUSED') &&
    row.status !== 'COMPLETED' &&
    row.status !== 'CANCELLED';

  const lastLocIso =
    allowLocation && row.last_location_at ? new Date(row.last_location_at).toISOString() : null;
  const stale =
    !lastLocIso ||
    row.sharing_state === 'PAUSED' ||
    Date.now() - new Date(lastLocIso).getTime() > 60000;

  let points: JourneyPointDTO[] = [];
  if (allowLocation) {
    const ptRes = await pool.query<{
      id: string;
      lat: number;
      lng: number;
      accuracy_meters: number | null;
      recorded_at: Date;
    }>(
      `SELECT id, lat, lng, accuracy_meters, recorded_at
       FROM journey_location_points
       WHERE journey_id = $1
       ORDER BY recorded_at ASC
       LIMIT 100`,
      [row.journey_id]
    );
    points = ptRes.rows.map((p) => ({
      id: p.id,
      lat: p.lat,
      lng: p.lng,
      accuracyMeters: p.accuracy_meters,
      recordedAt: new Date(p.recorded_at).toISOString(),
    }));
  }

  const checkInsRes = await pool.query<{
    id: string;
    event_type: JourneyCheckInType;
    note: string | null;
    created_at: Date;
  }>(
    `SELECT id, event_type, note, created_at
     FROM journey_check_ins
     WHERE journey_id = $1
     ORDER BY created_at DESC
     LIMIT 15`,
    [row.journey_id]
  );

  return {
    authorized: true as const,
    view: {
      journeyId: row.journey_id,
      recipientId: row.recipient_id,
      recipientName: row.contact_name,
      ownerName: row.owner_name,
      title: row.title,
      originLabel: row.share_destination_with_recipients ? row.origin_label : null,
      destinationLabel: row.share_destination_with_recipients ? row.destination_label : null,
      originLat: row.share_destination_with_recipients ? row.origin_lat : null,
      originLng: row.share_destination_with_recipients ? row.origin_lng : null,
      destinationLat: row.share_destination_with_recipients ? row.destination_lat : null,
      destinationLng: row.share_destination_with_recipients ? row.destination_lng : null,
      status: row.status,
      sharingState: row.sharing_state,
      locationPermissionGrantedToRecipient: Boolean(row.can_view_location),
      startedAt: new Date(row.started_at).toISOString(),
      estimatedArrivalAt: new Date(row.estimated_arrival_at).toISOString(),
      lastCheckInAt: row.last_check_in_at ? new Date(row.last_check_in_at).toISOString() : null,
      arrivedAt: row.arrived_at ? new Date(row.arrived_at).toISOString() : null,
      endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
      location:
        allowLocation && row.last_lat !== null && row.last_lng !== null
          ? {
              lat: row.last_lat,
              lng: row.last_lng,
              heading: row.last_heading ?? null,
              accuracyMeters: row.last_accuracy_meters,
              updatedAt: lastLocIso,
              stale,
            }
          : null,
      points,
      checkIns: checkInsRes.rows.map((c) => ({
        id: c.id,
        eventType: c.event_type,
        note: c.note,
        createdAt: new Date(c.created_at).toISOString(),
      })),
    },
  };
};
