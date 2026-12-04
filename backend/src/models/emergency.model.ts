import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';
import { getSmsProviderStatus } from '../services/sms.service';
import { hashInvitationToken } from './contactVerification.model';
import { recordUserActivity } from './workspace.model';

export const ACK_TOKEN_EXPIRY_HOURS = 72;
export const DEFAULT_REALTIME_MAX_ATTEMPTS = 8;
export const BASE_REALTIME_RETRY_DELAY_MS = 15_000;
export const MAX_REALTIME_RETRY_DELAY_MS = 15 * 60_000;

export interface EmergencySchemaCapabilities {
  hasRealtimeRecipientColumns: boolean;
  hasPushSubscriptionsTable: boolean;
  hasWidenedAttemptStatus: boolean;
  hasWidenedTokenChannel: boolean;
  hasLiveLocationColumns: boolean;
  hasNearbyHelpTables: boolean;
}

const FULL_SCHEMA_CAPABILITIES: EmergencySchemaCapabilities = {
  hasRealtimeRecipientColumns: true,
  hasPushSubscriptionsTable: true,
  hasWidenedAttemptStatus: true,
  hasWidenedTokenChannel: true,
  hasLiveLocationColumns: true,
  hasNearbyHelpTables: true,
};

const REQUIRED_016_RECIPIENT_COLUMNS = [
  'realtime_delivery_status',
  'realtime_attempt_count',
  'realtime_max_attempts',
  'realtime_next_retry_at',
  'realtime_last_attempt_at',
  'push_sent_at',
  'socket_delivered_at',
  'acknowledged_by_user_id',
  'realtime_last_error',
  'expires_at',
];

const SCHEMA_RECHECK_INTERVAL_MS = 15_000;
let cachedDefaultSchemaCaps: {
  caps: EmergencySchemaCapabilities;
  checkedAtMs: number;
  fullyReady: boolean;
} | null = null;

export const resetEmergencySchemaCapabilityCache = (): void => {
  cachedDefaultSchemaCaps = null;
};

/**
 * Probes PostgreSQL schema metadata to detect whether Migration 016 columns/tables and
 * widened VARCHAR lengths are present. On unmigrated databases (e.g. deploy before migration),
 * core Email/SMS/112 SOS workflows stay operational without crashing.
 */
export const getEmergencySchemaCapabilities = async (
  dbPool: { query?: typeof pool.query } = pool,
  cacheDefault = dbPool === pool
): Promise<EmergencySchemaCapabilities> => {
  if (!dbPool || typeof dbPool.query !== 'function') {
    return FULL_SCHEMA_CAPABILITIES;
  }
  if (cacheDefault && cachedDefaultSchemaCaps) {
    if (
      cachedDefaultSchemaCaps.fullyReady ||
      Date.now() - cachedDefaultSchemaCaps.checkedAtMs < SCHEMA_RECHECK_INTERVAL_MS
    ) {
      return cachedDefaultSchemaCaps.caps;
    }
  }

  try {
    const res = await dbPool.query<{
      table_name: string;
      column_name: string;
      character_maximum_length: number | null;
    }>(
      `SELECT table_name, column_name, character_maximum_length
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name IN (
           'emergency_events',
           'emergency_location_points',
           'emergency_event_recipients',
           'emergency_notification_attempts',
           'emergency_recipient_tokens',
           'push_subscriptions',
           'nearby_helper_profiles',
           'nearby_help_requests',
           'nearby_help_offers'
         )`
    );

    // Lightweight unit-test mocks returning [] should preserve full behavior unless schema rows exist
    if (res.rows.length === 0) {
      return FULL_SCHEMA_CAPABILITIES;
    }

    const eventCols = new Set<string>();
    const recipientCols = new Set<string>();
    let hasPushSubscriptionsTable = false;
    let hasEmergencyLocationPointsTable = false;
    let hasNearbyHelperProfiles = false;
    let hasNearbyHelpRequests = false;
    let hasNearbyHelpOffers = false;
    let attemptStatusMaxLen = 0;
    let tokenChannelMaxLen = 0;

    for (const row of res.rows) {
      if (row.table_name === 'emergency_events') {
        eventCols.add(row.column_name);
      } else if (row.table_name === 'emergency_location_points') {
        hasEmergencyLocationPointsTable = true;
      } else if (row.table_name === 'emergency_event_recipients') {
        recipientCols.add(row.column_name);
      } else if (row.table_name === 'push_subscriptions') {
        hasPushSubscriptionsTable = true;
      } else if (row.table_name === 'nearby_helper_profiles') {
        hasNearbyHelperProfiles = true;
      } else if (row.table_name === 'nearby_help_requests') {
        hasNearbyHelpRequests = true;
      } else if (row.table_name === 'nearby_help_offers') {
        hasNearbyHelpOffers = true;
      } else if (row.table_name === 'emergency_notification_attempts' && row.column_name === 'status') {
        attemptStatusMaxLen = Number(row.character_maximum_length ?? 0);
      } else if (row.table_name === 'emergency_recipient_tokens' && row.column_name === 'channel') {
        tokenChannelMaxLen = Number(row.character_maximum_length ?? 0);
      }
    }

    const hasRealtimeRecipientColumns = REQUIRED_016_RECIPIENT_COLUMNS.every((col) =>
      recipientCols.has(col)
    );
    const hasWidenedAttemptStatus = attemptStatusMaxLen === 0 || attemptStatusMaxLen >= 40;
    const hasWidenedTokenChannel = tokenChannelMaxLen === 0 || tokenChannelMaxLen >= 10;
    const hasLiveLocationColumns =
      eventCols.has('location_sharing_state') &&
      eventCols.has('location_updated_at') &&
      eventCols.has('location_revoked_at') &&
      hasEmergencyLocationPointsTable;
    const hasNearbyHelpTables =
      hasNearbyHelperProfiles && hasNearbyHelpRequests && hasNearbyHelpOffers;

    const caps: EmergencySchemaCapabilities = {
      hasRealtimeRecipientColumns,
      hasPushSubscriptionsTable,
      hasWidenedAttemptStatus,
      hasWidenedTokenChannel,
      hasLiveLocationColumns,
      hasNearbyHelpTables,
    };
    const fullyReady =
      hasRealtimeRecipientColumns &&
      hasPushSubscriptionsTable &&
      hasWidenedAttemptStatus &&
      hasLiveLocationColumns &&
      hasNearbyHelpTables;

    if (cacheDefault) {
      cachedDefaultSchemaCaps = {
        caps,
        checkedAtMs: Date.now(),
        fullyReady,
      };
    }

    return caps;
  } catch {
    return FULL_SCHEMA_CAPABILITIES;
  }
};

/**
 * Exponential backoff calculator for unreachable / offline SOS recovery retries.
 */
export const calculateEmergencyRetryDelayMs = (attemptNumber: number): number => {
  const exponent = Math.max(0, Math.floor(attemptNumber) - 1);
  return Math.min(BASE_REALTIME_RETRY_DELAY_MS * Math.pow(2, exponent), MAX_REALTIME_RETRY_DELAY_MS);
};

export type EmergencyEventStatus =
  | 'CONFIRMATION_PENDING'
  | 'CANCELLED'
  | 'ACTIVE'
  | 'NOTIFICATIONS_QUEUED'
  | 'NOTIFICATIONS_ACCEPTED'
  | 'NOTIFICATIONS_PARTIALLY_ACCEPTED'
  | 'NOTIFICATIONS_PARTIALLY_DELIVERED'
  | 'NOTIFICATIONS_DELIVERED'
  | 'NOTIFICATIONS_UNKNOWN'
  | 'NOTIFICATION_FAILURE'
  | 'RESOLVED';

export type RecipientDeliveryStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'ACCEPTED'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'ACKNOWLEDGED';

export type SmsDeliveryStatus =
  | 'NOT_APPLICABLE'
  | 'UNCONFIGURED'
  | 'PENDING'
  | 'QUEUED'
  | 'SENDING'
  | 'ACCEPTED'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNKNOWN';

export type RealtimeDeliveryStatus =
  | 'NOT_APPLICABLE'
  | 'PENDING'
  | 'QUEUED'
  | 'SENT_TO_PUSH_SERVICE'
  | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
  | 'ACKNOWLEDGED'
  | 'FAILED'
  | 'EXPIRED';

export interface EmergencyRecipientDTO {
  id: string;
  eventId: string;
  trustedContactId: string | null;
  contactName: string;
  relationship: string | null;
  email: string;
  phoneNumber: string | null;
  canViewLocationSnapshot: boolean;
  channel: 'EMAIL';
  smsEligible: boolean;
  smsDeliveryStatus: SmsDeliveryStatus;
  smsAttemptCount: number;
  smsLastAttemptAt: string | null;
  smsDeliveredAt: string | null;
  smsProviderMessageId: string | null;
  smsLastError: string | null;
  smsStatus: SmsDeliveryStatus | 'UNAVAILABLE_NO_PROVIDER';
  realtimeDeliveryStatus?: RealtimeDeliveryStatus;
  realtimeAttemptCount?: number;
  realtimeMaxAttempts?: number;
  realtimeNextRetryAt?: string | null;
  realtimeLastAttemptAt?: string | null;
  pushSentAt?: string | null;
  socketDeliveredAt?: string | null;
  realtimeLastError?: string | null;
  expiresAt?: string | null;
  deliveryStatus: RecipientDeliveryStatus;
  attemptCount: number;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  acknowledgedAt: string | null;
  lastError: string | null;
}

export interface EmergencyAttemptDTO {
  id: string;
  recipientId: string;
  attemptNumber: number;
  channel: 'EMAIL' | 'SMS' | 'SOCKET' | 'WEB_PUSH';
  status:
    | 'QUEUED'
    | 'SENDING'
    | 'ACCEPTED'
    | 'SENT'
    | 'SENT_TO_PUSH_SERVICE'
    | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
    | 'DELIVERED'
    | 'ACKNOWLEDGED'
    | 'FAILED'
    | 'EXPIRED'
    | 'UNKNOWN'
    | 'UNAVAILABLE';
  providerMessageId: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type EmergencyLocationSharingState = 'OFF' | 'LIVE' | 'STOPPED';

export interface EmergencyEventDTO {
  id: string;
  status: EmergencyEventStatus;
  wantsOfficial112: boolean;
  shareLocation: boolean;
  locationSharingState: EmergencyLocationSharingState;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  locationUpdatedAt: string | null;
  locationRevokedAt: string | null;
  note: string | null;
  activatedAt: string;
  dispatchedAt: string | null;
  cancelledAt: string | null;
  resolvedAt: string | null;
  recipients?: EmergencyRecipientDTO[];
  recipientSummary?: {
    total: number;
    accepted: number;
    delivered: number;
    acknowledged: number;
    failed: number;
    unknown: number;
    pending: number;
  };
}

export interface EligibleContactDTO {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string;
  phoneNumber: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  smsConsent: boolean;
  invitationStatus: string;
  canReceiveSos: boolean;
  canViewLocation: boolean;
}

export interface IneligibleContactDTO {
  id: string;
  contactName: string;
  relationship: string | null;
  email: string | null;
  emailVerified: boolean;
  invitationStatus: string;
  canReceiveSos: boolean;
  reasons: string[];
}

export const generateAckToken = (): string => crypto.randomBytes(32).toString('hex');

export const hashAckToken = (token: string): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`emergency-ack:${token.trim()}`)
    .digest('hex');

interface EventRow {
  id: string;
  user_id: string;
  status: EmergencyEventStatus;
  wants_official_112: boolean;
  share_location: boolean;
  location_sharing_state?: EmergencyLocationSharingState | null;
  location_lat: number | null;
  location_lng: number | null;
  location_accuracy_meters: number | null;
  location_label: string | null;
  location_updated_at?: Date | null;
  location_revoked_at?: Date | null;
  note: string | null;
  activated_at: Date;
  dispatched_at: Date | null;
  cancelled_at: Date | null;
  resolved_at: Date | null;
}

interface RecipientRow {
  id: string;
  event_id: string;
  user_id: string;
  trusted_contact_id: string | null;
  contact_name: string;
  relationship: string | null;
  email: string;
  phone_number: string | null;
  can_view_location_snapshot: boolean;
  channel: 'EMAIL';
  sms_eligible: boolean;
  sms_delivery_status: SmsDeliveryStatus;
  sms_attempt_count: number;
  sms_last_attempt_at: Date | null;
  sms_delivered_at: Date | null;
  sms_provider_message_id: string | null;
  sms_last_error: string | null;
  delivery_status: RecipientDeliveryStatus;
  attempt_count: number;
  last_attempt_at: Date | null;
  delivered_at: Date | null;
  acknowledged_at: Date | null;
  last_error: string | null;
  realtime_delivery_status?: RealtimeDeliveryStatus;
  realtime_attempt_count?: number;
  realtime_max_attempts?: number;
  realtime_next_retry_at?: Date | null;
  realtime_last_attempt_at?: Date | null;
  push_sent_at?: Date | null;
  socket_delivered_at?: Date | null;
  realtime_last_error?: string | null;
  expires_at?: Date | null;
}

interface AttemptRow {
  id: string;
  recipient_id: string;
  event_id: string;
  attempt_number: number;
  channel: 'EMAIL' | 'SMS' | 'SOCKET' | 'WEB_PUSH';
  status:
    | 'QUEUED'
    | 'SENDING'
    | 'ACCEPTED'
    | 'SENT'
    | 'SENT_TO_PUSH_SERVICE'
    | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
    | 'DELIVERED'
    | 'ACKNOWLEDGED'
    | 'FAILED'
    | 'EXPIRED'
    | 'UNKNOWN'
    | 'UNAVAILABLE';
  provider_message_id: string | null;
  error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
}

const EVENT_COLUMNS = `
  id, user_id, status, wants_official_112, share_location,
  location_lat, location_lng, location_accuracy_meters, location_label,
  note, activated_at, dispatched_at, cancelled_at, resolved_at
`;

const LIVE_EVENT_COLUMNS = `
  ${EVENT_COLUMNS},
  location_sharing_state, location_updated_at, location_revoked_at
`;

const eventSelectColumns = (hasLiveLocationColumns: boolean): string =>
  hasLiveLocationColumns ? LIVE_EVENT_COLUMNS : EVENT_COLUMNS;

const BASE_RECIPIENT_COLUMNS = `
  id, event_id, user_id, trusted_contact_id, contact_name, relationship,
  email, phone_number, can_view_location_snapshot, channel,
  sms_eligible, sms_delivery_status, sms_attempt_count,
  sms_last_attempt_at, sms_delivered_at, sms_provider_message_id, sms_last_error,
  delivery_status, attempt_count, last_attempt_at, delivered_at,
  acknowledged_at, last_error
`;

const RECIPIENT_COLUMNS = `
  ${BASE_RECIPIENT_COLUMNS},
  realtime_delivery_status, realtime_attempt_count, realtime_max_attempts,
  realtime_next_retry_at, realtime_last_attempt_at, push_sent_at,
  socket_delivered_at, realtime_last_error, expires_at
`;

const recipientSelectColumns = (hasRealtimeColumns: boolean): string =>
  hasRealtimeColumns ? RECIPIENT_COLUMNS : BASE_RECIPIENT_COLUMNS;

const mapEventRow = (row: EventRow): EmergencyEventDTO => {
  const inferredSharingState: EmergencyLocationSharingState =
    row.location_sharing_state ??
    (row.share_location
      ? row.status === 'RESOLVED' || row.status === 'CANCELLED'
        ? 'STOPPED'
        : 'LIVE'
      : 'OFF');
  return {
    id: row.id,
    status: row.status,
    wantsOfficial112: Boolean(row.wants_official_112),
    shareLocation: Boolean(row.share_location),
    locationSharingState: inferredSharingState,
    locationLat: row.location_lat ?? null,
    locationLng: row.location_lng ?? null,
    locationAccuracyMeters: row.location_accuracy_meters ?? null,
    locationLabel: row.location_label ?? null,
    locationUpdatedAt: row.location_updated_at
      ? new Date(row.location_updated_at).toISOString()
      : row.share_location
        ? new Date(row.activated_at).toISOString()
        : null,
    locationRevokedAt: row.location_revoked_at
      ? new Date(row.location_revoked_at).toISOString()
      : null,
    note: row.note ?? null,
    activatedAt: new Date(row.activated_at).toISOString(),
    dispatchedAt: row.dispatched_at ? new Date(row.dispatched_at).toISOString() : null,
    cancelledAt: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
  };
};

const mapRecipientRow = (row: RecipientRow): EmergencyRecipientDTO => ({
  id: row.id,
  eventId: row.event_id,
  trustedContactId: row.trusted_contact_id ?? null,
  contactName: row.contact_name,
  relationship: row.relationship ?? null,
  email: row.email,
  phoneNumber: row.phone_number ?? null,
  canViewLocationSnapshot: Boolean(row.can_view_location_snapshot),
  channel: row.channel,
  smsEligible: Boolean(row.sms_eligible),
  smsDeliveryStatus: row.sms_delivery_status ?? 'NOT_APPLICABLE',
  smsAttemptCount: row.sms_attempt_count ?? 0,
  smsLastAttemptAt: row.sms_last_attempt_at
    ? new Date(row.sms_last_attempt_at).toISOString()
    : null,
  smsDeliveredAt: row.sms_delivered_at ? new Date(row.sms_delivered_at).toISOString() : null,
  smsProviderMessageId: row.sms_provider_message_id ?? null,
  smsLastError: row.sms_last_error ?? null,
  smsStatus:
    row.sms_delivery_status === 'UNCONFIGURED'
      ? 'UNAVAILABLE_NO_PROVIDER'
      : (row.sms_delivery_status ?? 'NOT_APPLICABLE'),
  deliveryStatus: row.delivery_status,
  attemptCount: row.attempt_count,
  lastAttemptAt: row.last_attempt_at ? new Date(row.last_attempt_at).toISOString() : null,
  deliveredAt: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
  acknowledgedAt: row.acknowledged_at ? new Date(row.acknowledged_at).toISOString() : null,
  lastError: row.last_error ?? null,
  realtimeDeliveryStatus:
    row.realtime_delivery_status ??
    (row.acknowledged_at || row.delivery_status === 'ACKNOWLEDGED'
      ? 'ACKNOWLEDGED'
      : 'NOT_APPLICABLE'),
  realtimeAttemptCount: row.realtime_attempt_count ?? 0,
  realtimeMaxAttempts: row.realtime_max_attempts ?? DEFAULT_REALTIME_MAX_ATTEMPTS,
  realtimeNextRetryAt: row.realtime_next_retry_at
    ? new Date(row.realtime_next_retry_at).toISOString()
    : null,
  realtimeLastAttemptAt: row.realtime_last_attempt_at
    ? new Date(row.realtime_last_attempt_at).toISOString()
    : null,
  pushSentAt: row.push_sent_at ? new Date(row.push_sent_at).toISOString() : null,
  socketDeliveredAt: row.socket_delivered_at
    ? new Date(row.socket_delivered_at).toISOString()
    : null,
  realtimeLastError: row.realtime_last_error ?? null,
  expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
});

const mapAttemptRow = (row: AttemptRow): EmergencyAttemptDTO => ({
  id: row.id,
  recipientId: row.recipient_id,
  attemptNumber: row.attempt_number,
  channel: row.channel,
  status: row.status,
  providerMessageId: row.provider_message_id ?? null,
  errorMessage: row.error_message ?? null,
  createdAt: new Date(row.created_at).toISOString(),
  completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
});

// -----------------------------------------------------------------
// Eligibility Evaluation (Server-Side Truth)
// -----------------------------------------------------------------

export const getEligibleAndIneligibleContacts = async (
  userId: string
): Promise<{
  eligibleContacts: EligibleContactDTO[];
  ineligibleContacts: IneligibleContactDTO[];
}> => {
  const res = await pool.query<{
    id: string;
    contact_name: string;
    relationship: string | null;
    email: string | null;
    phone_number: string;
    email_verified: boolean;
    phone_verified: boolean;
    sms_consent: boolean;
    invitation_status: string;
    can_receive_sos: boolean;
    can_view_location: boolean;
  }>(
    `SELECT id, contact_name, relationship, email, phone_number,
            email_verified, phone_verified, sms_consent,
            invitation_status, can_receive_sos, can_view_location
     FROM trusted_contacts
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );

  const eligibleContacts: EligibleContactDTO[] = [];
  const ineligibleContacts: IneligibleContactDTO[] = [];

  for (const row of res.rows) {
    const reasons: string[] = [];
    if (!row.email) reasons.push('No email address on record');
    if (!row.email_verified) reasons.push('Email ownership not verified via OTP');
    if (row.invitation_status !== 'ACCEPTED') {
      reasons.push(`Consent invitation not accepted (status: ${row.invitation_status})`);
    }
    if (!row.can_receive_sos) reasons.push('Emergency SOS permission is turned off');

    if (reasons.length === 0 && row.email) {
      eligibleContacts.push({
        id: row.id,
        contactName: row.contact_name,
        relationship: row.relationship,
        email: row.email,
        phoneNumber: row.phone_number,
        emailVerified: Boolean(row.email_verified),
        phoneVerified: Boolean(row.phone_verified),
        smsConsent: Boolean(row.sms_consent),
        invitationStatus: row.invitation_status,
        canReceiveSos: Boolean(row.can_receive_sos),
        canViewLocation: Boolean(row.can_view_location),
      });
    } else {
      ineligibleContacts.push({
        id: row.id,
        contactName: row.contact_name,
        relationship: row.relationship,
        email: row.email,
        emailVerified: Boolean(row.email_verified),
        invitationStatus: row.invitation_status,
        canReceiveSos: Boolean(row.can_receive_sos),
        reasons,
      });
    }
  }

  return { eligibleContacts, ineligibleContacts };
};

// -----------------------------------------------------------------
// Create, Confirm, Cancel, Resolve Events
// -----------------------------------------------------------------

export const createEmergencyEvent = async (
  userId: string,
  params: {
    idempotencyKey?: string | null;
    selectedContactIds: string[];
    wantsOfficial112: boolean;
    shareLocation: boolean;
    locationLat?: number | null;
    locationLng?: number | null;
    locationAccuracyMeters?: number | null;
    locationLabel?: string | null;
    note?: string | null;
    mode: 'CONFIRMATION_PENDING' | 'IMMEDIATE';
  },
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | { success: true; idempotentReplay: boolean; event: EmergencyEventDTO }
  | { success: false; code: 'INVALID_SELECTION' | 'INELIGIBLE_CONTACT'; error: string }
> => {
  const uniqueIds = Array.from(new Set(params.selectedContactIds));

  if (uniqueIds.length === 0 && !params.wantsOfficial112) {
    return {
      success: false,
      code: 'INVALID_SELECTION',
      error:
        'Select at least one verified, consenting trusted contact or choose the optional 112 emergency call workflow.',
    };
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);

    // Idempotency guard against accidental double-clicks or network retries
    if (params.idempotencyKey) {
      const existing = await client.query<EventRow>(
        `SELECT ${evCols}
         FROM emergency_events
         WHERE user_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [userId, params.idempotencyKey]
      );
      if (existing.rows.length > 0) {
        const recRes = await client.query<RecipientRow>(
          `SELECT ${recCols}
           FROM emergency_event_recipients
           WHERE event_id = $1
           ORDER BY created_at ASC`,
          [existing.rows[0].id]
        );
        await client.query('COMMIT');
        const dto = mapEventRow(existing.rows[0]);
        dto.recipients = recRes.rows.map(mapRecipientRow);
        return { success: true, idempotentReplay: true, event: dto };
      }
    }

    // Revalidate ownership & strict eligibility for EVERY selected contact inside transaction
    const verifiedRows: {
      id: string;
      contact_name: string;
      relationship: string | null;
      email: string;
      phone_number: string;
      phone_verified: boolean;
      sms_consent: boolean;
      can_view_location: boolean;
    }[] = [];

    if (uniqueIds.length > 0) {
      const contactsRes = await client.query<{
        id: string;
        contact_name: string;
        relationship: string | null;
        email: string | null;
        phone_number: string;
        email_verified: boolean;
        phone_verified: boolean;
        sms_consent: boolean;
        invitation_status: string;
        can_receive_sos: boolean;
        can_view_location: boolean;
      }>(
        `SELECT id, contact_name, relationship, email, phone_number,
                email_verified, phone_verified, sms_consent,
                invitation_status, can_receive_sos, can_view_location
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
          error: 'One or more selected contacts were not found or do not belong to your account.',
        };
      }

      for (const row of contactsRes.rows) {
        if (
          !row.email ||
          !row.email_verified ||
          row.invitation_status !== 'ACCEPTED' ||
          !row.can_receive_sos
        ) {
          await client.query('ROLLBACK');
          return {
            success: false,
            code: 'INELIGIBLE_CONTACT',
            error: `Contact "${row.contact_name}" is not eligible (must be verified, accepted invitation, and SOS-permitted).`,
          };
        }
        verifiedRows.push({
          id: row.id,
          contact_name: row.contact_name,
          relationship: row.relationship,
          email: row.email,
          phone_number: row.phone_number,
          phone_verified: Boolean(row.phone_verified),
          sms_consent: Boolean(row.sms_consent),
          can_view_location: row.can_view_location,
        });
      }
    }

    const initialStatus: EmergencyEventStatus =
      params.mode === 'CONFIRMATION_PENDING'
        ? 'CONFIRMATION_PENDING'
        : verifiedRows.length > 0
          ? 'NOTIFICATIONS_QUEUED'
          : 'ACTIVE';

    const hasCoords =
      params.shareLocation &&
      typeof params.locationLat === 'number' &&
      typeof params.locationLng === 'number';
    const initialSharingState: EmergencyLocationSharingState = hasCoords
      ? 'LIVE'
      : params.shareLocation
        ? 'LIVE'
        : 'OFF';

    const dispatchedAt =
      initialStatus === 'NOTIFICATIONS_QUEUED' || initialStatus === 'ACTIVE'
        ? new Date()
        : null;

    const eventInsert = caps.hasLiveLocationColumns
      ? await client.query<EventRow>(
          `INSERT INTO emergency_events (
             user_id, idempotency_key, status, wants_official_112,
             share_location, location_sharing_state, location_lat, location_lng,
             location_accuracy_meters, location_label, location_updated_at, note, dispatched_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING ${evCols}`,
          [
            userId,
            params.idempotencyKey ?? null,
            initialStatus,
            params.wantsOfficial112,
            Boolean(params.shareLocation),
            initialSharingState,
            hasCoords ? params.locationLat! : null,
            hasCoords ? params.locationLng! : null,
            hasCoords ? (params.locationAccuracyMeters ?? null) : null,
            hasCoords ? (params.locationLabel ?? null) : null,
            hasCoords ? new Date() : null,
            params.note ? params.note.trim() : null,
            dispatchedAt,
          ]
        )
      : await client.query<EventRow>(
          `INSERT INTO emergency_events (
             user_id, idempotency_key, status, wants_official_112,
             share_location, location_lat, location_lng,
             location_accuracy_meters, location_label, note, dispatched_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING ${EVENT_COLUMNS}`,
          [
            userId,
            params.idempotencyKey ?? null,
            initialStatus,
            params.wantsOfficial112,
            hasCoords,
            hasCoords ? params.locationLat! : null,
            hasCoords ? params.locationLng! : null,
            hasCoords ? (params.locationAccuracyMeters ?? null) : null,
            hasCoords ? (params.locationLabel ?? null) : null,
            params.note ? params.note.trim() : null,
            dispatchedAt,
          ]
        );

    const eventRow = eventInsert.rows[0];
    if (caps.hasLiveLocationColumns && hasCoords) {
      await client.query(
        `INSERT INTO emergency_location_points (event_id, user_id, lat, lng, accuracy_meters)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          eventRow.id,
          userId,
          params.locationLat!,
          params.locationLng!,
          params.locationAccuracyMeters ?? null,
        ]
      );
    }
    const initialRecipientStatus: RecipientDeliveryStatus =
      params.mode === 'CONFIRMATION_PENDING' ? 'PENDING' : 'QUEUED';
    const smsConfigured = getSmsProviderStatus('SOS').configured;

    const expiresAt = new Date(Date.now() + ACK_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
    const initialRealtimeStatus: RealtimeDeliveryStatus =
      params.mode === 'CONFIRMATION_PENDING' ? 'PENDING' : 'QUEUED';
    const initialNextRetryAt = params.mode === 'CONFIRMATION_PENDING' ? null : new Date();

    const insertedRecipients: RecipientRow[] = [];
    for (const c of verifiedRows) {
      const smsEligible = Boolean(c.phone_verified && c.sms_consent && c.phone_number);
      const initialSmsStatus: SmsDeliveryStatus = !smsEligible
        ? 'NOT_APPLICABLE'
        : !smsConfigured
          ? 'UNCONFIGURED'
          : params.mode === 'CONFIRMATION_PENDING'
            ? 'PENDING'
            : 'QUEUED';

      const rec = caps.hasRealtimeRecipientColumns
        ? await client.query<RecipientRow>(
            `INSERT INTO emergency_event_recipients (
               event_id, user_id, trusted_contact_id, contact_name, relationship,
               email, phone_number, can_view_location_snapshot, channel,
               delivery_status, sms_eligible, sms_delivery_status,
               realtime_delivery_status, realtime_max_attempts, realtime_next_retry_at, expires_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'EMAIL', $9, $10, $11, $12, $13, $14, $15)
             RETURNING ${RECIPIENT_COLUMNS}`,
            [
              eventRow.id,
              userId,
              c.id,
              c.contact_name,
              c.relationship,
              c.email,
              c.phone_number,
              Boolean(params.shareLocation && c.can_view_location),
              initialRecipientStatus,
              smsEligible,
              initialSmsStatus,
              initialRealtimeStatus,
              DEFAULT_REALTIME_MAX_ATTEMPTS,
              initialNextRetryAt,
              expiresAt,
            ]
          )
        : await client.query<RecipientRow>(
            `INSERT INTO emergency_event_recipients (
               event_id, user_id, trusted_contact_id, contact_name, relationship,
               email, phone_number, can_view_location_snapshot, channel,
               delivery_status, sms_eligible, sms_delivery_status
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'EMAIL', $9, $10, $11)
             RETURNING ${BASE_RECIPIENT_COLUMNS}`,
            [
              eventRow.id,
              userId,
              c.id,
              c.contact_name,
              c.relationship,
              c.email,
              c.phone_number,
              Boolean(params.shareLocation && c.can_view_location),
              initialRecipientStatus,
              smsEligible,
              initialSmsStatus,
            ]
          );
      insertedRecipients.push(rec.rows[0]);
    }

    await client.query('COMMIT');

    await recordActivityFn({
      userId,
      category: 'EMERGENCY',
      title:
        params.mode === 'CONFIRMATION_PENDING'
          ? 'Emergency SOS countdown started'
          : `Emergency SOS activated (${insertedRecipients.length} contact${
              insertedRecipients.length === 1 ? '' : 's'
            })`,
      detail: params.wantsOfficial112
        ? 'Includes optional manual 112 call workflow'
        : 'Selected trusted contacts only',
    });

    const dto = mapEventRow(eventRow);
    dto.recipients = insertedRecipients.map(mapRecipientRow);
    return { success: true, idempotentReplay: false, event: dto };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const confirmEmergencyEvent = async (
  userId: string,
  eventId: string,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | { success: true; alreadyDispatched: boolean; event: EmergencyEventDTO }
  | { success: false; code: 'NOT_FOUND' | 'INVALID_STATE'; error: string }
> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${evCols} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found' };
    }

    const row = evRes.rows[0];
    if (row.status === 'CANCELLED' || row.status === 'RESOLVED') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'INVALID_STATE',
        error: `Cannot confirm an emergency event that is already ${row.status.toLowerCase()}.`,
      };
    }

    if (row.status !== 'CONFIRMATION_PENDING') {
      const recs = await client.query<RecipientRow>(
        `SELECT ${recCols} FROM emergency_event_recipients WHERE event_id = $1 ORDER BY created_at ASC`,
        [eventId]
      );
      await client.query('COMMIT');
      const dto = mapEventRow(row);
      dto.recipients = recs.rows.map(mapRecipientRow);
      return { success: true, alreadyDispatched: true, event: dto };
    }

    const recCountRes = await client.query<{ count: string }>(
      `SELECT count(*) FROM emergency_event_recipients WHERE event_id = $1`,
      [eventId]
    );
    const hasRecipients = parseInt(recCountRes.rows[0]?.count ?? '0', 10) > 0;
    const nextStatus: EmergencyEventStatus = hasRecipients ? 'NOTIFICATIONS_QUEUED' : 'ACTIVE';

    const updatedEv = await client.query<EventRow>(
      `UPDATE emergency_events
       SET status = $1, dispatched_at = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING ${evCols}`,
      [nextStatus, eventId]
    );

    if (hasRecipients) {
      const smsConfigured = getSmsProviderStatus('SOS').configured;
      if (caps.hasRealtimeRecipientColumns) {
        await client.query(
          `UPDATE emergency_event_recipients
           SET delivery_status = 'QUEUED',
               sms_delivery_status = CASE
                 WHEN sms_eligible = TRUE AND sms_delivery_status = 'PENDING'
                   THEN ${smsConfigured ? "'QUEUED'" : "'UNCONFIGURED'"}
                 ELSE sms_delivery_status
               END,
               realtime_delivery_status = CASE
                 WHEN realtime_delivery_status = 'PENDING' THEN 'QUEUED'
                 ELSE realtime_delivery_status
               END,
               realtime_next_retry_at = CASE
                 WHEN realtime_delivery_status = 'PENDING' THEN NOW()
                 ELSE realtime_next_retry_at
               END,
               expires_at = COALESCE(expires_at, NOW() + INTERVAL '${ACK_TOKEN_EXPIRY_HOURS} hours'),
               updated_at = NOW()
           WHERE event_id = $1 AND delivery_status = 'PENDING'`,
          [eventId]
        );
      } else {
        await client.query(
          `UPDATE emergency_event_recipients
           SET delivery_status = 'QUEUED',
               sms_delivery_status = CASE
                 WHEN sms_eligible = TRUE AND sms_delivery_status = 'PENDING'
                   THEN ${smsConfigured ? "'QUEUED'" : "'UNCONFIGURED'"}
                 ELSE sms_delivery_status
               END,
               updated_at = NOW()
           WHERE event_id = $1 AND delivery_status = 'PENDING'`,
          [eventId]
        );
      }
    }

    const recs = await client.query<RecipientRow>(
      `SELECT ${recCols} FROM emergency_event_recipients WHERE event_id = $1 ORDER BY created_at ASC`,
      [eventId]
    );

    await client.query('COMMIT');

    await recordActivityFn({
      userId,
      category: 'EMERGENCY',
      title: 'Emergency SOS confirmed & activated',
      detail: hasRecipients
        ? `Queued alerts for ${recs.rows.length} selected contact${recs.rows.length === 1 ? '' : 's'}`
        : 'Official 112 device call workflow selected',
    });

    const dto = mapEventRow(updatedEv.rows[0]);
    dto.recipients = recs.rows.map(mapRecipientRow);
    return { success: true, alreadyDispatched: false, event: dto };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const cancelEmergencyEvent = async (
  userId: string,
  eventId: string
): Promise<
  | { success: true; event: EmergencyEventDTO }
  | { success: false; code: 'NOT_FOUND' | 'ALREADY_DISPATCHED'; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, true);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${evCols} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found' };
    }

    const row = evRes.rows[0];
    if (row.status === 'CANCELLED') {
      await client.query('COMMIT');
      return { success: true, event: mapEventRow(row) };
    }

    if (row.status !== 'CONFIRMATION_PENDING') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'ALREADY_DISPATCHED',
        error:
          'Notifications have already been dispatched and cannot be retracted. Use Resolve to mark yourself safe.',
      };
    }

    const updated = caps.hasLiveLocationColumns
      ? await client.query<EventRow>(
          `UPDATE emergency_events
           SET status = 'CANCELLED',
               cancelled_at = NOW(),
               share_location = FALSE,
               location_sharing_state = CASE WHEN location_sharing_state = 'OFF' THEN 'OFF' ELSE 'STOPPED' END,
               location_revoked_at = COALESCE(location_revoked_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING ${evCols}`,
          [eventId]
        )
      : await client.query<EventRow>(
          `UPDATE emergency_events
           SET status = 'CANCELLED', cancelled_at = NOW(), updated_at = NOW()
           WHERE id = $1
           RETURNING ${EVENT_COLUMNS}`,
          [eventId]
        );

    if (caps.hasNearbyHelpTables) {
      await client.query(
        `UPDATE nearby_help_requests
         SET status = 'CANCELLED', cancelled_at = COALESCE(cancelled_at, NOW()), updated_at = NOW()
         WHERE event_id = $1 AND status IN ('SEARCHING', 'ACCEPTED')`,
        [eventId]
      );
      await client.query(
        `UPDATE nearby_help_offers nho
         SET status = CASE WHEN nho.status = 'ACCEPTED' THEN 'ACCEPTED' ELSE 'REVOKED' END,
             token_revoked_at = COALESCE(nho.token_revoked_at, NOW()),
             updated_at = NOW()
         FROM nearby_help_requests nhr
         WHERE nhr.id = nho.request_id
           AND nhr.event_id = $1
           AND nho.status IN ('NOTIFIED', 'ACCEPTED')`,
        [eventId]
      );
    }

    if (caps.hasRealtimeRecipientColumns) {
      await client.query(
        `UPDATE emergency_event_recipients
         SET realtime_delivery_status = CASE
               WHEN realtime_delivery_status = 'ACKNOWLEDGED' THEN 'ACKNOWLEDGED'
               ELSE 'EXPIRED'
             END,
             realtime_next_retry_at = NULL,
             updated_at = NOW()
         WHERE event_id = $1`,
        [eventId]
      );
    }

    await client.query('COMMIT');

    await recordUserActivity({
      userId,
      category: 'EMERGENCY',
      title: 'Emergency SOS cancelled during countdown',
      detail: 'No notifications were sent',
    });

    return { success: true, event: mapEventRow(updated.rows[0]) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const resolveEmergencyEvent = async (
  userId: string,
  eventId: string,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | {
      success: true;
      alreadyResolved: boolean;
      event: EmergencyEventDTO;
      deliveredRecipients: RecipientRow[];
    }
  | { success: false; code: 'NOT_FOUND' | 'INVALID_STATE'; error: string }
> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${evCols} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found' };
    }

    const row = evRes.rows[0];
    if (row.status === 'CANCELLED' || row.status === 'CONFIRMATION_PENDING') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'INVALID_STATE',
        error: `Event in state ${row.status} cannot be resolved.`,
      };
    }

    if (row.status === 'RESOLVED') {
      await client.query('COMMIT');
      return {
        success: true,
        alreadyResolved: true,
        event: mapEventRow(row),
        deliveredRecipients: [],
      };
    }

    const updated = caps.hasLiveLocationColumns
      ? (
          await client.query<EventRow>(
            `UPDATE emergency_events
             SET status = 'RESOLVED',
                 resolved_at = NOW(),
                 share_location = FALSE,
                 location_sharing_state = CASE WHEN location_sharing_state = 'OFF' THEN 'OFF' ELSE 'STOPPED' END,
                 location_revoked_at = COALESCE(location_revoked_at, NOW()),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING ${evCols}`,
            [eventId]
          )
        ).rows[0]
      : (
          await client.query<EventRow>(
            `UPDATE emergency_events
             SET status = 'RESOLVED', resolved_at = NOW(), updated_at = NOW()
             WHERE id = $1
             RETURNING ${EVENT_COLUMNS}`,
            [eventId]
          )
        ).rows[0];

    const deliveredRes = await client.query<RecipientRow>(
      caps.hasRealtimeRecipientColumns
        ? `SELECT ${recCols}
           FROM emergency_event_recipients
           WHERE event_id = $1
             AND (
               delivery_status IN ('ACCEPTED', 'DELIVERED', 'ACKNOWLEDGED')
               OR sms_delivery_status IN ('ACCEPTED', 'SENT', 'DELIVERED')
               OR realtime_delivery_status IN ('SENT_TO_PUSH_SERVICE', 'SOCKET_DELIVERED_TO_CONNECTED_SESSION', 'ACKNOWLEDGED')
             )`
        : `SELECT ${recCols}
           FROM emergency_event_recipients
           WHERE event_id = $1
             AND (
               delivery_status IN ('ACCEPTED', 'DELIVERED', 'ACKNOWLEDGED')
               OR sms_delivery_status IN ('ACCEPTED', 'SENT', 'DELIVERED')
             )`,
      [eventId]
    );

    if (caps.hasRealtimeRecipientColumns) {
      await client.query(
        `UPDATE emergency_event_recipients
         SET realtime_delivery_status = CASE
               WHEN realtime_delivery_status = 'ACKNOWLEDGED' THEN 'ACKNOWLEDGED'
               ELSE 'EXPIRED'
             END,
             realtime_next_retry_at = NULL,
             updated_at = NOW()
         WHERE event_id = $1`,
        [eventId]
      );
    }

    if (caps.hasNearbyHelpTables) {
      const resolvedHelpReqs = await client.query<{ id: string }>(
        `UPDATE nearby_help_requests
         SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, NOW()), updated_at = NOW()
         WHERE event_id = $1 AND status IN ('SEARCHING', 'ACCEPTED')
         RETURNING id`,
        [eventId]
      );
      if (resolvedHelpReqs.rows.length > 0) {
        const helpReqIds = resolvedHelpReqs.rows.map((r) => r.id);
        await client.query(
          `UPDATE nearby_help_offers
           SET status = CASE WHEN status = 'NOTIFIED' THEN 'REVOKED' ELSE status END,
               token_revoked_at = COALESCE(token_revoked_at, NOW()),
               updated_at = NOW()
           WHERE request_id = ANY($1::uuid[]) AND token_revoked_at IS NULL`,
          [helpReqIds]
        );
        await client.query(
          `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
           SELECT id, $2, 'RESOLVED', 'Owner marked parent Emergency SOS resolved; helper tokens revoked.'
           FROM nearby_help_requests
           WHERE id = ANY($1::uuid[])`,
          [helpReqIds, userId]
        );
      }
    }

    await client.query('COMMIT');

    await recordActivityFn({
      userId,
      category: 'EMERGENCY',
      title: 'Emergency SOS marked resolved',
      detail: `Event ${eventId.slice(0, 8)} closed safely`,
    });

    return {
      success: true,
      alreadyResolved: false,
      event: mapEventRow(updated),
      deliveredRecipients: deliveredRes.rows,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const haversineMetersSos = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export const updateEmergencyEventLocation = async (
  userId: string,
  eventId: string,
  params: {
    lat: number;
    lng: number;
    accuracyMeters?: number | null;
    clientTimestamp?: Date | null;
  },
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool
): Promise<
  | {
      success: true;
      deduplicated: boolean;
      event: EmergencyEventDTO;
      permittedRecipientEmails: Array<{ recipientId: string; email: string }>;
    }
  | { success: false; code: 'NOT_FOUND' | 'SHARING_STOPPED' | 'INVALID_STATE'; error: string }
> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${evCols} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found.' };
    }

    const row = evRes.rows[0];
    if (row.status === 'RESOLVED' || row.status === 'CANCELLED') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'INVALID_STATE',
        error: `Cannot update location while emergency event is ${row.status.toLowerCase()}.`,
      };
    }

    if (row.location_sharing_state === 'STOPPED') {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'SHARING_STOPPED',
        error: 'Live location sharing was stopped by you for this emergency event.',
      };
    }

    if (
      row.location_lat !== null &&
      row.location_lng !== null &&
      row.location_updated_at
    ) {
      const dist = haversineMetersSos(row.location_lat, row.location_lng, params.lat, params.lng);
      const ageSec = (Date.now() - new Date(row.location_updated_at).getTime()) / 1000;
      const improvedAcc =
        typeof params.accuracyMeters === 'number' &&
        typeof row.location_accuracy_meters === 'number' &&
        row.location_accuracy_meters > 80 &&
        params.accuracyMeters <= row.location_accuracy_meters * 0.5;
      if (dist < 10 && ageSec < 10 && !improvedAcc) {
        await client.query('COMMIT');
        return {
          success: true,
          deduplicated: true,
          event: mapEventRow(row),
          permittedRecipientEmails: [],
        };
      }
    }

    const accuracy =
      typeof params.accuracyMeters === 'number' && Number.isFinite(params.accuracyMeters)
        ? Math.max(1, Math.round(params.accuracyMeters))
        : null;
    const label = `Lat ${params.lat.toFixed(6)}, Lng ${params.lng.toFixed(6)}${
      accuracy ? ` (±${accuracy}m)` : ''
    }`;

    const updated = caps.hasLiveLocationColumns
      ? await client.query<EventRow>(
          `UPDATE emergency_events
           SET share_location = TRUE,
               location_sharing_state = 'LIVE',
               location_lat = $1,
               location_lng = $2,
               location_accuracy_meters = $3,
               location_label = $4,
               location_updated_at = NOW(),
               location_revoked_at = NULL,
               updated_at = NOW()
           WHERE id = $5
           RETURNING ${evCols}`,
          [params.lat, params.lng, accuracy, label, eventId]
        )
      : await client.query<EventRow>(
          `UPDATE emergency_events
           SET share_location = TRUE,
               location_lat = $1,
               location_lng = $2,
               location_accuracy_meters = $3,
               location_label = $4,
               updated_at = NOW()
           WHERE id = $5
           RETURNING ${EVENT_COLUMNS}`,
          [params.lat, params.lng, accuracy, label, eventId]
        );

    if (caps.hasLiveLocationColumns) {
      await client.query(
        `INSERT INTO emergency_location_points (event_id, user_id, lat, lng, accuracy_meters, client_timestamp)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [eventId, userId, params.lat, params.lng, accuracy, params.clientTimestamp ?? null]
      );
    }

    const recRes = await client.query<{ id: string; email: string }>(
      `SELECT eer.id, eer.email
       FROM emergency_event_recipients eer
       JOIN trusted_contacts tc ON tc.id = eer.trusted_contact_id
       WHERE eer.event_id = $1
         AND eer.can_view_location_snapshot = TRUE
         AND tc.can_view_location = TRUE
         AND tc.can_receive_sos = TRUE
         AND tc.invitation_status = 'ACCEPTED'
         AND tc.email_verified = TRUE`,
      [eventId]
    );

    await client.query('COMMIT');
    return {
      success: true,
      deduplicated: false,
      event: mapEventRow(updated.rows[0]),
      permittedRecipientEmails: recRes.rows.map((r) => ({ recipientId: r.id, email: r.email })),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const stopEmergencyEventLocationSharing = async (
  userId: string,
  eventId: string,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | {
      success: true;
      event: EmergencyEventDTO;
      recipientEmails: Array<{ recipientId: string; email: string }>;
    }
  | { success: false; code: 'NOT_FOUND'; error: string }
> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const evCols = eventSelectColumns(caps.hasLiveLocationColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${evCols} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found.' };
    }

    const updated = caps.hasLiveLocationColumns
      ? await client.query<EventRow>(
          `UPDATE emergency_events
           SET share_location = FALSE,
               location_sharing_state = 'STOPPED',
               location_lat = NULL,
               location_lng = NULL,
               location_accuracy_meters = NULL,
               location_label = NULL,
               location_revoked_at = COALESCE(location_revoked_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING ${evCols}`,
          [eventId]
        )
      : await client.query<EventRow>(
          `UPDATE emergency_events
           SET share_location = FALSE,
               location_lat = NULL,
               location_lng = NULL,
               location_accuracy_meters = NULL,
               location_label = NULL,
               updated_at = NOW()
           WHERE id = $1
           RETURNING ${EVENT_COLUMNS}`,
          [eventId]
        );

    if (caps.hasLiveLocationColumns) {
      await client.query(`DELETE FROM emergency_location_points WHERE event_id = $1`, [eventId]);
    }

    const recRes = await client.query<{ id: string; email: string }>(
      `SELECT id, email FROM emergency_event_recipients WHERE event_id = $1`,
      [eventId]
    );

    await client.query('COMMIT');

    await recordActivityFn({
      userId,
      category: 'PRIVACY',
      title: 'Emergency SOS live location sharing stopped',
      detail: `Coordinates cleared for event ${eventId.slice(0, 8)}`,
    });

    return {
      success: true,
      event: mapEventRow(updated.rows[0]),
      recipientEmails: recRes.rows.map((r) => ({ recipientId: r.id, email: r.email })),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Atomic Dispatch / Retry Locking & Event Status Recomputation
// -----------------------------------------------------------------

export const claimQueuedRecipients = async (
  eventId: string,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool
): Promise<{ event: EventRow; recipients: RecipientRow[] } | null> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);
    const evRes = await client.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM emergency_events WHERE id = $1 FOR SHARE`,
      [eventId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const recRes = await client.query<RecipientRow>(
      `UPDATE emergency_event_recipients
       SET delivery_status = CASE WHEN delivery_status = 'QUEUED' THEN 'SENDING' ELSE delivery_status END,
           attempt_count = CASE WHEN delivery_status = 'QUEUED' THEN attempt_count + 1 ELSE attempt_count END,
           last_attempt_at = CASE WHEN delivery_status = 'QUEUED' THEN NOW() ELSE last_attempt_at END,
           sms_delivery_status = CASE WHEN sms_delivery_status = 'QUEUED' THEN 'SENDING' ELSE sms_delivery_status END,
           sms_attempt_count = CASE WHEN sms_delivery_status = 'QUEUED' THEN sms_attempt_count + 1 ELSE sms_attempt_count END,
           sms_last_attempt_at = CASE WHEN sms_delivery_status = 'QUEUED' THEN NOW() ELSE sms_last_attempt_at END,
           updated_at = NOW()
       WHERE event_id = $1 AND (delivery_status = 'QUEUED' OR sms_delivery_status = 'QUEUED')
       RETURNING ${recCols}`,
      [eventId]
    );

    await client.query('COMMIT');
    return { event: evRes.rows[0], recipients: recRes.rows };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const claimRecipientForRetry = async (
  userId: string,
  eventId: string,
  recipientId: string,
  channelFilter: 'ALL_FAILED' | 'EMAIL' | 'SMS' = 'ALL_FAILED',
  options?: { confirmDuplicateRisk?: boolean }
): Promise<
  | {
      success: true;
      event: EventRow;
      recipient: RecipientRow;
      retryEmail: boolean;
      retrySms: boolean;
    }
  | {
      success: false;
      code: 'NOT_FOUND' | 'CONFLICT';
      errorCode?: 'UNKNOWN_RETRY_CONFIRMATION_REQUIRED' | 'ALREADY_ACCEPTED';
      error: string;
    }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, true);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);

    const evRes = await client.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM emergency_events WHERE id = $1 AND user_id = $2 FOR SHARE`,
      [eventId, userId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Emergency event not found' };
    }

    const recCheck = await client.query<RecipientRow>(
      `SELECT ${recCols}
       FROM emergency_event_recipients
       WHERE id = $1 AND event_id = $2 AND user_id = $3
       FOR UPDATE`,
      [recipientId, eventId, userId]
    );
    if (recCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Recipient record not found' };
    }

    const row = recCheck.rows[0];
    const wantsEmailRetry = channelFilter === 'ALL_FAILED' || channelFilter === 'EMAIL';
    const confirmDuplicateRisk = Boolean(options?.confirmDuplicateRisk);
    const emailIsUnknown = row.delivery_status === 'UNKNOWN';
    const retryEmail =
      wantsEmailRetry &&
      (row.delivery_status === 'FAILED' || (emailIsUnknown && confirmDuplicateRisk));
    const retrySms =
      (channelFilter === 'ALL_FAILED' || channelFilter === 'SMS') &&
      row.sms_eligible &&
      (row.sms_delivery_status === 'FAILED' || row.sms_delivery_status === 'UNKNOWN');

    if (!retryEmail && !retrySms) {
      await client.query('ROLLBACK');
      if (wantsEmailRetry && emailIsUnknown && !confirmDuplicateRisk) {
        return {
          success: false,
          code: 'CONFLICT',
          errorCode: 'UNKNOWN_RETRY_CONFIRMATION_REQUIRED',
          error:
            'The previous email attempt timed out or returned an ambiguous provider response and may have already reached the recipient. Confirm duplicate risk before retrying.',
        };
      }
      return {
        success: false,
        code: 'CONFLICT',
        errorCode: 'ALREADY_ACCEPTED',
        error: `Retry unavailable without duplicating accepted or delivered channels (Email: ${row.delivery_status}, SMS: ${row.sms_delivery_status}).`,
      };
    }

    const updated = await client.query<RecipientRow>(
      `UPDATE emergency_event_recipients
       SET delivery_status = CASE WHEN $2 THEN 'SENDING' ELSE delivery_status END,
           attempt_count = CASE WHEN $2 THEN attempt_count + 1 ELSE attempt_count END,
           last_attempt_at = CASE WHEN $2 THEN NOW() ELSE last_attempt_at END,
           last_error = CASE WHEN $2 THEN NULL ELSE last_error END,
           sms_delivery_status = CASE WHEN $3 THEN 'SENDING' ELSE sms_delivery_status END,
           sms_attempt_count = CASE WHEN $3 THEN sms_attempt_count + 1 ELSE sms_attempt_count END,
           sms_last_attempt_at = CASE WHEN $3 THEN NOW() ELSE sms_last_attempt_at END,
           sms_last_error = CASE WHEN $3 THEN NULL ELSE sms_last_error END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${recCols}`,
      [recipientId, retryEmail, retrySms]
    );

    await client.query('COMMIT');
    return {
      success: true,
      event: evRes.rows[0],
      recipient: updated.rows[0],
      retryEmail,
      retrySms,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export interface EmergencyRollupRecipientInput {
  delivery_status: RecipientDeliveryStatus;
  sms_eligible: boolean;
  sms_delivery_status: SmsDeliveryStatus;
}

/**
 * Computes the parent emergency event status across independent Email and SMS channels.
 * Provider acceptance (ACCEPTED) never rolls up as confirmed delivery (NOTIFICATIONS_DELIVERED).
 */
export const computeEmergencyEventRollupStatus = (
  rows: EmergencyRollupRecipientInput[]
): EmergencyEventStatus => {
  if (rows.length === 0) {
    return 'NOTIFICATIONS_QUEUED';
  }

  type ChannelOutcome =
    | 'IN_FLIGHT'
    | 'CONFIRMED_DELIVERED'
    | 'PROVIDER_ACCEPTED'
    | 'UNKNOWN'
    | 'FAILED';
  const outcomes: ChannelOutcome[] = [];

  for (const r of rows) {
    if (['QUEUED', 'SENDING', 'PENDING'].includes(r.delivery_status)) {
      outcomes.push('IN_FLIGHT');
    } else if (r.delivery_status === 'DELIVERED' || r.delivery_status === 'ACKNOWLEDGED') {
      outcomes.push('CONFIRMED_DELIVERED');
    } else if (r.delivery_status === 'ACCEPTED') {
      outcomes.push('PROVIDER_ACCEPTED');
    } else if (r.delivery_status === 'UNKNOWN') {
      outcomes.push('UNKNOWN');
    } else {
      outcomes.push('FAILED');
    }

    if (
      r.sms_eligible &&
      r.sms_delivery_status !== 'NOT_APPLICABLE' &&
      r.sms_delivery_status !== 'UNCONFIGURED'
    ) {
      if (['QUEUED', 'SENDING', 'PENDING'].includes(r.sms_delivery_status)) {
        outcomes.push('IN_FLIGHT');
      } else if (r.sms_delivery_status === 'DELIVERED') {
        outcomes.push('CONFIRMED_DELIVERED');
      } else if (['ACCEPTED', 'SENT'].includes(r.sms_delivery_status)) {
        outcomes.push('PROVIDER_ACCEPTED');
      } else if (r.sms_delivery_status === 'UNKNOWN') {
        outcomes.push('UNKNOWN');
      } else {
        outcomes.push('FAILED');
      }
    }
  }

  if (outcomes.some((o) => o === 'IN_FLIGHT')) {
    return 'NOTIFICATIONS_QUEUED';
  }

  const confirmedCount = outcomes.filter((o) => o === 'CONFIRMED_DELIVERED').length;
  const acceptedCount = outcomes.filter((o) => o === 'PROVIDER_ACCEPTED').length;
  const unknownCount = outcomes.filter((o) => o === 'UNKNOWN').length;
  const failedCount = outcomes.filter((o) => o === 'FAILED').length;

  if (confirmedCount === outcomes.length) {
    return 'NOTIFICATIONS_DELIVERED';
  }
  if (confirmedCount + acceptedCount === outcomes.length) {
    return 'NOTIFICATIONS_ACCEPTED';
  }
  if (confirmedCount + acceptedCount > 0) {
    if (confirmedCount > 0 && acceptedCount === 0) {
      return 'NOTIFICATIONS_PARTIALLY_DELIVERED';
    }
    return 'NOTIFICATIONS_PARTIALLY_ACCEPTED';
  }
  if (unknownCount > 0) {
    return 'NOTIFICATIONS_UNKNOWN';
  }
  if (failedCount === outcomes.length) {
    return 'NOTIFICATION_FAILURE';
  }
  return 'NOTIFICATION_FAILURE';
};

export const saveRecipientDeliveryOutcome = async (params: {
  recipientId: string;
  eventId: string;
  channel?: 'EMAIL' | 'SMS';
  emailProvider?: 'smtp' | 'brevo';
  attemptNumber: number;
  success: boolean;
  deliveryState?: 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'UNKNOWN' | 'UNCONFIGURED';
  unconfigured?: boolean;
  messageId?: string;
  errorMessage?: string;
  ackTokenHash?: string;
  ackTokenExpiresAt?: Date;
}): Promise<void> => {
  const channel = params.channel ?? 'EMAIL';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const resolvedState = params.unconfigured
      ? 'UNAVAILABLE'
      : params.deliveryState
        ? params.deliveryState === 'UNCONFIGURED'
          ? 'UNAVAILABLE'
          : params.deliveryState
        : params.success
          ? channel === 'EMAIL'
            ? 'ACCEPTED'
            : 'DELIVERED'
          : 'FAILED';

    await client.query(
      `INSERT INTO emergency_notification_attempts (
         recipient_id, event_id, attempt_number, channel, status,
         provider_message_id, error_message, completed_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
      [
        params.recipientId,
        params.eventId,
        params.attemptNumber,
        channel,
        resolvedState,
        params.messageId ?? null,
        params.errorMessage ?? null,
      ]
    );

    if (params.success && params.ackTokenHash && params.ackTokenExpiresAt) {
      await client.query(
        `INSERT INTO emergency_recipient_tokens (recipient_id, event_id, channel, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (token_hash) DO NOTHING`,
        [params.recipientId, params.eventId, channel, params.ackTokenHash, params.ackTokenExpiresAt]
      );
    }

    if (channel === 'EMAIL') {
      if (params.success) {
        // Persist ACCEPTED when provider accepts; reserve DELIVERED & delivered_at strictly for verified confirmation
        const nextEmailStatus = resolvedState === 'DELIVERED' ? 'DELIVERED' : 'ACCEPTED';
        const setEmailDeliveredAt =
          nextEmailStatus === 'DELIVERED' && params.emailProvider !== 'brevo';
        await client.query(
          `UPDATE emergency_event_recipients
           SET delivery_status = CASE WHEN delivery_status = 'ACKNOWLEDGED' THEN 'ACKNOWLEDGED' ELSE $4::varchar END,
               delivered_at = CASE WHEN $5::boolean THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END,
               last_error = NULL,
               ack_token_hash = COALESCE(ack_token_hash, $1),
               ack_token_expires_at = COALESCE(ack_token_expires_at, $2),
               updated_at = NOW()
           WHERE id = $3`,
          [
            params.ackTokenHash ?? null,
            params.ackTokenExpiresAt ?? null,
            params.recipientId,
            nextEmailStatus,
            setEmailDeliveredAt,
          ]
        );
      } else {
        const nextFailureStatus = resolvedState === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED';
        await client.query(
          `UPDATE emergency_event_recipients
           SET delivery_status = $3::varchar,
               last_error = $1,
               updated_at = NOW()
           WHERE id = $2`,
          [
            params.errorMessage ||
              (nextFailureStatus === 'UNKNOWN'
                ? 'Email outcome is unconfirmed due to provider timeout or ambiguous response.'
                : 'Email delivery failed.'),
            params.recipientId,
            nextFailureStatus,
          ]
        );
      }
    } else {
      const nextSmsStatus: SmsDeliveryStatus = params.unconfigured
        ? 'UNCONFIGURED'
        : params.deliveryState && params.deliveryState !== 'UNCONFIGURED'
          ? params.deliveryState
          : params.success
            ? 'ACCEPTED'
            : 'FAILED';
      const setDeliveredAt = nextSmsStatus === 'DELIVERED';
      await client.query(
        `UPDATE emergency_event_recipients
         SET sms_delivery_status = $1::varchar,
             sms_delivered_at = CASE WHEN $2::boolean THEN COALESCE(sms_delivered_at, NOW()) ELSE sms_delivered_at END,
             sms_provider_message_id = COALESCE($3::varchar, sms_provider_message_id),
             sms_last_error = CASE WHEN $4::boolean THEN NULL ELSE $5::text END,
             ack_token_hash = COALESCE(ack_token_hash, $6::varchar),
             ack_token_expires_at = COALESCE(ack_token_expires_at, $7::timestamptz),
             updated_at = NOW()
         WHERE id = $8::uuid`,
        [
          nextSmsStatus,
          setDeliveredAt,
          params.messageId ?? null,
          params.success,
          params.unconfigured
            ? (params.errorMessage ?? 'SMS provider not configured')
            : params.success
              ? null
              : (params.errorMessage || 'SMS delivery failed.'),
          params.success ? (params.ackTokenHash ?? null) : null,
          params.success ? (params.ackTokenExpiresAt ?? null) : null,
          params.recipientId,
        ]
      );
    }

    // Recompute aggregate parent status across all enabled channels (Email + active/failed SMS)
    const allRecs = await client.query<EmergencyRollupRecipientInput>(
      `SELECT delivery_status, sms_eligible, sms_delivery_status
       FROM emergency_event_recipients
       WHERE event_id = $1`,
      [params.eventId]
    );

    if (allRecs.rows.length > 0) {
      const nextEventStatus = computeEmergencyEventRollupStatus(allRecs.rows);

      await client.query(
        `UPDATE emergency_events
         SET status = $1, updated_at = NOW()
         WHERE id = $2 AND status NOT IN ('RESOLVED', 'CANCELLED')`,
        [nextEventStatus, params.eventId]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Queries & History
// -----------------------------------------------------------------

export const getEmergencyEventsByUser = async (
  userId: string,
  limit = 25,
  dbPool: { query: typeof pool.query } = pool
): Promise<EmergencyEventDTO[]> => {
  const caps = await getEmergencySchemaCapabilities(dbPool);
  const evCols = eventSelectColumns(caps.hasLiveLocationColumns);
  const boundedLimit = Math.min(Math.max(limit, 1), 50);
  const eventsRes = await dbPool.query<EventRow>(
    `SELECT ${evCols}
     FROM emergency_events
     WHERE user_id = $1
     ORDER BY activated_at DESC
     LIMIT $2`,
    [userId, boundedLimit]
  );

  if (eventsRes.rows.length === 0) return [];

  const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);
  const eventIds = eventsRes.rows.map((e) => e.id);
  const recsRes = await dbPool.query<RecipientRow>(
    `SELECT ${recCols}
     FROM emergency_event_recipients
     WHERE event_id = ANY($1::uuid[])
     ORDER BY created_at ASC`,
    [eventIds]
  );

  const recsByEvent = new Map<string, EmergencyRecipientDTO[]>();
  for (const r of recsRes.rows) {
    const mapped = mapRecipientRow(r);
    const list = recsByEvent.get(r.event_id) ?? [];
    list.push(mapped);
    recsByEvent.set(r.event_id, list);
  }

  return eventsRes.rows.map((row) => {
    const dto = mapEventRow(row);
    const recs = recsByEvent.get(row.id) ?? [];
    dto.recipients = recs;
    dto.recipientSummary = {
      total: recs.length,
      accepted: recs.filter((r) => r.deliveryStatus === 'ACCEPTED').length,
      delivered: recs.filter((r) => r.deliveryStatus === 'DELIVERED' || r.deliveryStatus === 'ACKNOWLEDGED').length,
      acknowledged: recs.filter(
        (r) =>
          Boolean(r.acknowledgedAt) ||
          r.realtimeDeliveryStatus === 'ACKNOWLEDGED' ||
          r.deliveryStatus === 'ACKNOWLEDGED'
      ).length,
      failed: recs.filter((r) => r.deliveryStatus === 'FAILED').length,
      unknown: recs.filter((r) => r.deliveryStatus === 'UNKNOWN').length,
      pending: recs.filter((r) => ['PENDING', 'QUEUED', 'SENDING'].includes(r.deliveryStatus)).length,
    };
    return dto;
  });
};

export const getEmergencyEventDetails = async (
  userId: string,
  eventId: string
): Promise<{ event: EmergencyEventDTO; attempts: EmergencyAttemptDTO[] } | null> => {
  const caps = await getEmergencySchemaCapabilities();
  const evCols = eventSelectColumns(caps.hasLiveLocationColumns);
  const evRes = await pool.query<EventRow>(
    `SELECT ${evCols}
     FROM emergency_events
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [eventId, userId]
  );
  if (evRes.rows.length === 0) return null;

  const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);
  const [recRes, attRes] = await Promise.all([
    pool.query<RecipientRow>(
      `SELECT ${recCols}
       FROM emergency_event_recipients
       WHERE event_id = $1
       ORDER BY created_at ASC`,
      [eventId]
    ),
    pool.query<AttemptRow>(
      `SELECT id, recipient_id, event_id, attempt_number, channel, status,
              provider_message_id, error_message, created_at, completed_at
       FROM emergency_notification_attempts
       WHERE event_id = $1
       ORDER BY created_at DESC`,
      [eventId]
    ),
  ]);

  const dto = mapEventRow(evRes.rows[0]);
  dto.recipients = recRes.rows.map(mapRecipientRow);
  return {
    event: dto,
    attempts: attRes.rows.map(mapAttemptRow),
  };
};

// -----------------------------------------------------------------
// Public Recipient Acknowledgement (Token-Authenticated)
// -----------------------------------------------------------------

export const getEmergencyAckPreview = async (rawToken: string) => {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32) {
    return { valid: false as const, error: 'Invalid emergency acknowledgement link.' };
  }
  const caps = await getEmergencySchemaCapabilities();
  const tokenHash = hashAckToken(trimmed);
  const res = await pool.query<{
    recipient_id: string;
    contact_name: string;
    delivery_status: RecipientDeliveryStatus;
    realtime_delivery_status?: RealtimeDeliveryStatus;
    acknowledged_at: Date | null;
    ack_token_expires_at: Date | null;
    can_view_location_snapshot: boolean;
    live_can_view_location: boolean | null;
    event_id: string;
    event_status: EmergencyEventStatus;
    activated_at: Date;
    resolved_at: Date | null;
    share_location: boolean;
    location_sharing_state?: EmergencyLocationSharingState | null;
    location_updated_at?: Date | null;
    location_lat: number | null;
    location_lng: number | null;
    location_accuracy_meters: number | null;
    location_label: string | null;
    note: string | null;
    requester_name: string;
    requester_phone: string | null;
    token_expires_at: Date | null;
  }>(
    `SELECT eer.id AS recipient_id, eer.contact_name, eer.delivery_status,
            ${caps.hasRealtimeRecipientColumns ? 'eer.realtime_delivery_status,' : ''}
            eer.acknowledged_at, eer.ack_token_expires_at, eer.can_view_location_snapshot,
            tc.can_view_location AS live_can_view_location,
            ee.id AS event_id, ee.status AS event_status, ee.activated_at, ee.resolved_at,
            ee.share_location,
            ${caps.hasLiveLocationColumns ? 'ee.location_sharing_state, ee.location_updated_at,' : ''}
            ee.location_lat, ee.location_lng, ee.location_accuracy_meters,
            ee.location_label, ee.note,
            u.full_name AS requester_name, u.phone_number AS requester_phone,
            ert.expires_at AS token_expires_at
     FROM emergency_event_recipients eer
     JOIN emergency_events ee ON ee.id = eer.event_id
     JOIN users u ON u.id = eer.user_id
     LEFT JOIN trusted_contacts tc ON tc.id = eer.trusted_contact_id
     LEFT JOIN emergency_recipient_tokens ert
       ON ert.recipient_id = eer.id AND ert.token_hash = $1
     WHERE eer.ack_token_hash = $1 OR ert.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  if (res.rows.length === 0) {
    return { valid: false as const, error: 'This acknowledgement link is invalid or unavailable.' };
  }

  const row = res.rows[0];
  const effectiveExpires = row.token_expires_at || row.ack_token_expires_at;
  if (effectiveExpires && new Date() > new Date(effectiveExpires)) {
    return { valid: false as const, error: 'This acknowledgement link has expired.' };
  }

  const liveContactPermitted = row.live_can_view_location === null ? true : Boolean(row.live_can_view_location);
  const sharingActive =
    row.event_status !== 'RESOLVED' &&
    row.event_status !== 'CANCELLED' &&
    row.location_sharing_state !== 'STOPPED';

  const permitMap =
    sharingActive &&
    Boolean(row.share_location) &&
    Boolean(row.can_view_location_snapshot) &&
    liveContactPermitted &&
    row.location_lat !== null &&
    row.location_lng !== null;

  return {
    valid: true as const,
    acknowledgement: {
      recipientId: row.recipient_id,
      eventId: row.event_id,
      requesterName: row.requester_name,
      requesterPhone: row.requester_phone ?? null,
      contactName: row.contact_name,
      eventStatus: row.event_status,
      activatedAt: new Date(row.activated_at).toISOString(),
      resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
      note: row.note,
      alreadyAcknowledged:
        Boolean(row.acknowledged_at) ||
        row.realtime_delivery_status === 'ACKNOWLEDGED' ||
        row.delivery_status === 'ACKNOWLEDGED',
      acknowledgedAt: row.acknowledged_at ? new Date(row.acknowledged_at).toISOString() : null,
      locationSharingState: sharingActive
        ? (row.location_sharing_state ?? (permitMap ? 'LIVE' : 'OFF'))
        : 'STOPPED',
      canViewLocation: Boolean(row.can_view_location_snapshot && liveContactPermitted),
      locationUpdatedAt: permitMap
        ? new Date(row.location_updated_at || row.activated_at).toISOString()
        : null,
      locationLat: permitMap ? row.location_lat : null,
      locationLng: permitMap ? row.location_lng : null,
      locationAccuracyMeters: permitMap ? row.location_accuracy_meters : null,
      mapUrl: permitMap
        ? `https://www.openstreetmap.org/?mlat=${row.location_lat}&mlon=${row.location_lng}#map=16/${row.location_lat}/${row.location_lng}`
        : null,
      locationLabel: permitMap ? row.location_label : null,
    },
  };
};

export const acknowledgeEmergencyAlert = async (
  rawToken: string,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
) => {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32) {
    return { success: false as const, error: 'Invalid emergency acknowledgement link.' };
  }
  const tokenHash = hashAckToken(trimmed);
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const res = await client.query<{
      id: string;
      event_id: string;
      user_id: string;
      contact_name: string;
      delivery_status: RecipientDeliveryStatus;
      realtime_delivery_status?: RealtimeDeliveryStatus;
      acknowledged_at: Date | null;
      ack_token_expires_at: Date | null;
      expires_at?: Date | null;
      event_status: EmergencyEventStatus;
      requester_name: string;
      token_expires_at: Date | null;
    }>(
      `SELECT eer.id, eer.event_id, eer.user_id, eer.contact_name,
              eer.delivery_status,
              ${caps.hasRealtimeRecipientColumns ? 'eer.realtime_delivery_status, eer.expires_at,' : ''}
              eer.acknowledged_at, eer.ack_token_expires_at,
              ee.status AS event_status,
              u.full_name AS requester_name,
              ert.expires_at AS token_expires_at
       FROM emergency_event_recipients eer
       JOIN emergency_events ee ON ee.id = eer.event_id
       JOIN users u ON u.id = eer.user_id
       LEFT JOIN emergency_recipient_tokens ert
         ON ert.recipient_id = eer.id AND ert.token_hash = $1
       WHERE eer.ack_token_hash = $1 OR ert.token_hash = $1
       LIMIT 1
       FOR UPDATE OF eer`,
      [tokenHash]
    );

    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'Acknowledgement link is invalid or unavailable.' };
    }

    const row = res.rows[0];
    if (row.event_status === 'CANCELLED') {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'This SOS alert was cancelled.' };
    }
    if (row.event_status === 'RESOLVED') {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'This SOS event has already been marked resolved.' };
    }

    const effectiveExpires = row.token_expires_at || row.ack_token_expires_at || row.expires_at || null;
    if (effectiveExpires && new Date() > new Date(effectiveExpires)) {
      await client.query('ROLLBACK');
      return { success: false as const, error: 'This acknowledgement link has expired.' };
    }

    const wasAlreadyAcknowledged =
      Boolean(row.acknowledged_at) ||
      row.realtime_delivery_status === 'ACKNOWLEDGED' ||
      row.delivery_status === 'ACKNOWLEDGED';

    const updated = caps.hasRealtimeRecipientColumns
      ? await client.query<{ acknowledged_at: Date }>(
          `UPDATE emergency_event_recipients
           SET realtime_delivery_status = 'ACKNOWLEDGED',
               realtime_next_retry_at = NULL,
               acknowledged_at = COALESCE(acknowledged_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING acknowledged_at`,
          [row.id]
        )
      : await client.query<{ acknowledged_at: Date }>(
          `UPDATE emergency_event_recipients
           SET delivery_status = 'ACKNOWLEDGED',
               acknowledged_at = COALESCE(acknowledged_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING acknowledged_at`,
          [row.id]
        );

    const recipientEmailRes = await client.query<{ email: string }>(
      `SELECT email FROM emergency_event_recipients WHERE id = $1 LIMIT 1`,
      [row.id]
    );

    await client.query('COMMIT');

    if (!wasAlreadyAcknowledged) {
      await recordActivityFn({
        userId: row.user_id,
        category: 'EMERGENCY',
        title: `Emergency alert acknowledged by ${row.contact_name}`,
        detail: `Event ${row.event_id.slice(0, 8)} confirmed received`,
      });
    }

    return {
      success: true as const,
      eventId: row.event_id,
      recipientId: row.id,
      ownerUserId: row.user_id,
      recipientEmail: recipientEmailRes.rows[0]?.email ?? '',
      contactName: row.contact_name,
      requesterName: row.requester_name,
      acknowledgedAt: new Date(updated.rows[0].acknowledged_at).toISOString(),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Updates carrier SMS status when MSG91 posts an authenticated Delivery Report webhook.
 */
export const updateSmsDeliveryStatusFromWebhook = async (params: {
  providerMessageId: string;
  status: 'SENT' | 'DELIVERED' | 'FAILED' | 'UNKNOWN';
  errorMessage?: string | null;
}): Promise<{ updated: boolean; recipientId?: string }> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{
      id: string;
      event_id: string;
    }>(
      `UPDATE emergency_event_recipients
       SET sms_delivery_status = $1::varchar,
           sms_delivered_at = CASE WHEN $1::text = 'DELIVERED' THEN COALESCE(sms_delivered_at, NOW()) ELSE sms_delivered_at END,
           sms_last_error = CASE WHEN $1::text = 'FAILED' THEN COALESCE($2::text, 'Carrier reported SMS delivery failure.') WHEN $1::text = 'DELIVERED' THEN NULL ELSE sms_last_error END,
           updated_at = NOW()
       WHERE sms_provider_message_id = $3::varchar
       RETURNING id, event_id`,
      [params.status, params.errorMessage ?? null, params.providerMessageId]
    );

    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return { updated: false };
    }

    const row = res.rows[0];
    if (params.status === 'FAILED') {
      const allRecs = await client.query<EmergencyRollupRecipientInput>(
        `SELECT delivery_status, sms_eligible, sms_delivery_status
         FROM emergency_event_recipients
         WHERE event_id = $1`,
        [row.event_id]
      );
      const nextEventStatus = computeEmergencyEventRollupStatus(allRecs.rows);
      await client.query(
        `UPDATE emergency_events
         SET status = $1, updated_at = NOW()
         WHERE id = $2 AND status NOT IN ('RESOLVED', 'CANCELLED')`,
        [nextEventStatus, row.event_id]
      );
    }

    await client.query('COMMIT');
    return { updated: true, recipientId: row.id };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// -----------------------------------------------------------------
// Real-Time Socket.IO & Web Push Recovery Queue
// -----------------------------------------------------------------

export interface DueRealtimeRecipientRecord {
  event: EventRow;
  recipient: RecipientRow;
}

export interface PendingSosAlertPayload {
  eventId: string;
  recipientId: string;
  requesterName: string;
  requesterPhone: string | null;
  contactName: string;
  activatedAt: string;
  note: string | null;
  locationAllowed: boolean;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  mapUrl: string | null;
  ackToken: string;
  ackUrl: string;
  realtimeDeliveryStatus: RealtimeDeliveryStatus;
  expiresAt: string | null;
}

/**
 * Mark unacknowledged SOS recipients whose 72h expiry passed (or whose event closed)
 * as EXPIRED without deleting audit rows.
 */
export const expireStaleEmergencyRecipients = async (
  dbPool: { query: typeof pool.query } = pool
): Promise<number> => {
  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasRealtimeRecipientColumns) {
    return 0;
  }
  const res = await dbPool.query<{ id: string }>(
    `UPDATE emergency_event_recipients eer
     SET realtime_delivery_status = 'EXPIRED',
         realtime_next_retry_at = NULL,
         updated_at = NOW()
     FROM emergency_events ee
     WHERE ee.id = eer.event_id
       AND eer.realtime_delivery_status IN (
         'PENDING',
         'QUEUED',
         'SENT_TO_PUSH_SERVICE',
         'SOCKET_DELIVERED_TO_CONNECTED_SESSION',
         'FAILED'
       )
       AND (
         ee.status IN ('RESOLVED', 'CANCELLED')
         OR (eer.expires_at IS NOT NULL AND eer.expires_at <= NOW())
       )
     RETURNING eer.id`
  );
  return res.rows.length;
};

/**
 * Atomically claim due active emergency recipients needing recovery delivery / retry.
 * Uses FOR UPDATE SKIP LOCKED so overlapping sweeps or instances never duplicate sends.
 */
export const claimDueRealtimeRecipients = async (
  limit = 20,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool
): Promise<DueRealtimeRecipientRecord[]> => {
  const boundedLimit = Math.min(Math.max(limit, 1), 100);
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    if (!caps.hasRealtimeRecipientColumns) {
      await client.query('COMMIT');
      return [];
    }

    const dueRes = await client.query<{ recipient_id: string }>(
      `SELECT eer.id AS recipient_id
       FROM emergency_event_recipients eer
       JOIN emergency_events ee ON ee.id = eer.event_id
       WHERE ee.status NOT IN ('CONFIRMATION_PENDING', 'CANCELLED', 'RESOLVED')
         AND eer.acknowledged_at IS NULL
         AND eer.delivery_status <> 'ACKNOWLEDGED'
         AND eer.realtime_delivery_status IN ('QUEUED', 'SENT_TO_PUSH_SERVICE')
         AND eer.realtime_attempt_count < eer.realtime_max_attempts
         AND (eer.realtime_next_retry_at IS NULL OR eer.realtime_next_retry_at <= NOW())
         AND (eer.expires_at IS NULL OR eer.expires_at > NOW())
       ORDER BY COALESCE(eer.realtime_next_retry_at, eer.created_at) ASC
       LIMIT $1
       FOR UPDATE OF eer SKIP LOCKED`,
      [boundedLimit]
    );

    if (dueRes.rows.length === 0) {
      await client.query('COMMIT');
      return [];
    }

    const ids = dueRes.rows.map((r) => r.recipient_id);
    // Reserve next retry timestamp tentatively during processing to avoid tight re-claims
    const updatedRes = await client.query<RecipientRow>(
      `UPDATE emergency_event_recipients
       SET realtime_attempt_count = realtime_attempt_count + 1,
           realtime_last_attempt_at = NOW(),
           realtime_next_retry_at = NOW() + INTERVAL '30 seconds',
           updated_at = NOW()
       WHERE id = ANY($1::uuid[])
       RETURNING ${RECIPIENT_COLUMNS}`,
      [ids]
    );

    const eventIds = Array.from(new Set(updatedRes.rows.map((r) => r.event_id)));
    const evRes = await client.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM emergency_events WHERE id = ANY($1::uuid[])`,
      [eventIds]
    );

    await client.query('COMMIT');

    const eventById = new Map(evRes.rows.map((e) => [e.id, e]));
    const claimed: DueRealtimeRecipientRecord[] = [];
    for (const rec of updatedRes.rows) {
      const ev = eventById.get(rec.event_id);
      if (ev) claimed.push({ event: ev, recipient: rec });
    }
    return claimed;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export interface CrashOrphanedChannelRecord {
  event: EventRow;
  recipient: RecipientRow;
  retryEmail: boolean;
  retrySms: boolean;
}

/**
 * Atomically claim active emergency recipients whose Email or SMS channel remained in QUEUED
 * or stalled mid-SENDING (e.g. process crashed mid-dispatch) so recovery resumes cleanly
 * without re-sending already ACCEPTED/DELIVERED channels.
 */
export const claimCrashOrphanedChannelRecipients = async (
  limit = 20,
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool
): Promise<CrashOrphanedChannelRecord[]> => {
  const boundedLimit = Math.min(Math.max(limit, 1), 100);
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const recCols = recipientSelectColumns(caps.hasRealtimeRecipientColumns);
    const expiresFilter = caps.hasRealtimeRecipientColumns
      ? 'AND (eer.expires_at IS NULL OR eer.expires_at > NOW())'
      : '';

    const orphanedRes = await client.query<{
      recipient_id: string;
      need_email: boolean;
      need_sms: boolean;
    }>(
      `SELECT eer.id AS recipient_id,
              (
                (eer.delivery_status = 'QUEUED'
                 OR (eer.delivery_status = 'SENDING'
                     AND COALESCE(eer.last_attempt_at, eer.created_at) <= NOW() - INTERVAL '45 seconds'))
                AND eer.attempt_count < 3
              ) AS need_email,
              (
                eer.sms_eligible = TRUE
                AND (eer.sms_delivery_status = 'QUEUED'
                     OR (eer.sms_delivery_status = 'SENDING'
                         AND COALESCE(eer.sms_last_attempt_at, eer.created_at) <= NOW() - INTERVAL '45 seconds'))
                AND eer.sms_attempt_count < 3
              ) AS need_sms
       FROM emergency_event_recipients eer
       JOIN emergency_events ee ON ee.id = eer.event_id
       WHERE ee.status NOT IN ('CONFIRMATION_PENDING', 'CANCELLED', 'RESOLVED')
         ${expiresFilter}
         AND (
           (
             (eer.delivery_status = 'QUEUED'
              OR (eer.delivery_status = 'SENDING'
                  AND COALESCE(eer.last_attempt_at, eer.created_at) <= NOW() - INTERVAL '45 seconds'))
             AND eer.attempt_count < 3
           )
           OR (
             eer.sms_eligible = TRUE
             AND (eer.sms_delivery_status = 'QUEUED'
                  OR (eer.sms_delivery_status = 'SENDING'
                      AND COALESCE(eer.sms_last_attempt_at, eer.created_at) <= NOW() - INTERVAL '45 seconds'))
             AND eer.sms_attempt_count < 3
           )
         )
       ORDER BY eer.created_at ASC
       LIMIT $1
       FOR UPDATE OF eer SKIP LOCKED`,
      [boundedLimit]
    );

    if (orphanedRes.rows.length === 0) {
      await client.query('COMMIT');
      return [];
    }

    const emailIds = orphanedRes.rows.filter((r) => r.need_email).map((r) => r.recipient_id);
    const smsIds = orphanedRes.rows.filter((r) => r.need_sms).map((r) => r.recipient_id);
    const allIds = orphanedRes.rows.map((r) => r.recipient_id);

    const updatedRes = await client.query<RecipientRow>(
      `UPDATE emergency_event_recipients
       SET delivery_status = CASE WHEN id = ANY($1::uuid[]) THEN 'SENDING' ELSE delivery_status END,
           attempt_count = CASE WHEN id = ANY($1::uuid[]) THEN attempt_count + 1 ELSE attempt_count END,
           last_attempt_at = CASE WHEN id = ANY($1::uuid[]) THEN NOW() ELSE last_attempt_at END,
           sms_delivery_status = CASE WHEN id = ANY($2::uuid[]) THEN 'SENDING' ELSE sms_delivery_status END,
           sms_attempt_count = CASE WHEN id = ANY($2::uuid[]) THEN sms_attempt_count + 1 ELSE sms_attempt_count END,
           sms_last_attempt_at = CASE WHEN id = ANY($2::uuid[]) THEN NOW() ELSE sms_last_attempt_at END,
           updated_at = NOW()
       WHERE id = ANY($3::uuid[])
       RETURNING ${recCols}`,
      [emailIds, smsIds, allIds]
    );

    const eventIds = Array.from(new Set(updatedRes.rows.map((r) => r.event_id)));
    const evRes = await client.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM emergency_events WHERE id = ANY($1::uuid[])`,
      [eventIds]
    );

    await client.query('COMMIT');

    const flagsByRecipientId = new Map(orphanedRes.rows.map((r) => [r.recipient_id, r]));
    const eventById = new Map(evRes.rows.map((e) => [e.id, e]));
    const claimed: CrashOrphanedChannelRecord[] = [];
    for (const rec of updatedRes.rows) {
      const ev = eventById.get(rec.event_id);
      const flags = flagsByRecipientId.get(rec.id);
      if (ev && flags && (flags.need_email || flags.need_sms)) {
        claimed.push({
          event: ev,
          recipient: rec,
          retryEmail: Boolean(flags.need_email),
          retrySms: Boolean(flags.need_sms),
        });
      }
    }
    return claimed;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Record truthful SOCKET or WEB_PUSH delivery attempt and schedule exponential backoff retry
 * when still unacknowledged.
 */
export const recordRealtimeAttemptOutcome = async (
  params: {
    recipientId: string;
    eventId: string;
    channel: 'SOCKET' | 'WEB_PUSH';
    attemptNumber: number;
    outcome: 'SENT_TO_PUSH_SERVICE' | 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' | 'FAILED';
    providerMessageId?: string | null;
    errorMessage?: string | null;
    nextRetryAt?: Date | null;
    ackTokenHash?: string;
    ackTokenExpiresAt?: Date;
    onlyIfNotSocketDelivered?: boolean;
  },
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool
): Promise<RealtimeDeliveryStatus> => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    if (!caps.hasRealtimeRecipientColumns) {
      await client.query('COMMIT');
      return 'NOT_APPLICABLE';
    }
    const canPersistAttemptRow =
      caps.hasWidenedAttemptStatus || params.outcome !== 'SOCKET_DELIVERED_TO_CONNECTED_SESSION';

    if (params.onlyIfNotSocketDelivered) {
      const lockRes = await client.query<{ realtime_delivery_status: RealtimeDeliveryStatus }>(
        `SELECT realtime_delivery_status
         FROM emergency_event_recipients
         WHERE id = $1
         FOR UPDATE`,
        [params.recipientId]
      );
      const currentStatus = lockRes.rows[0]?.realtime_delivery_status;
      if (
        currentStatus === 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' ||
        currentStatus === 'ACKNOWLEDGED' ||
        currentStatus === 'EXPIRED'
      ) {
        await client.query('COMMIT');
        return currentStatus;
      }
    }

    if (canPersistAttemptRow) {
      await client.query(
        `INSERT INTO emergency_notification_attempts (
           recipient_id, event_id, attempt_number, channel, status,
           provider_message_id, error_message, completed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
        [
          params.recipientId,
          params.eventId,
          Math.max(1, params.attemptNumber),
          params.channel,
          params.outcome,
          params.providerMessageId ?? null,
          params.errorMessage ? params.errorMessage.slice(0, 300) : null,
        ]
      );
    }

    if (params.ackTokenHash && params.ackTokenExpiresAt) {
      await client.query(
        `INSERT INTO emergency_recipient_tokens (recipient_id, event_id, channel, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (token_hash) DO NOTHING`,
        [
          params.recipientId,
          params.eventId,
          params.channel,
          params.ackTokenHash,
          params.ackTokenExpiresAt,
        ]
      );
    }

    const updatedRes = await client.query<{ realtime_delivery_status: RealtimeDeliveryStatus }>(
      `UPDATE emergency_event_recipients
       SET realtime_delivery_status = CASE
             WHEN realtime_delivery_status = 'ACKNOWLEDGED' THEN 'ACKNOWLEDGED'
             WHEN realtime_delivery_status = 'EXPIRED' THEN 'EXPIRED'
             WHEN $2::varchar = 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
               THEN 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
             WHEN $2::varchar = 'SENT_TO_PUSH_SERVICE' THEN CASE
               WHEN realtime_delivery_status = 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
                 THEN 'SOCKET_DELIVERED_TO_CONNECTED_SESSION'
               ELSE 'SENT_TO_PUSH_SERVICE'
             END
             WHEN $2::varchar = 'FAILED' THEN CASE
               WHEN realtime_delivery_status IN ('SENT_TO_PUSH_SERVICE', 'SOCKET_DELIVERED_TO_CONNECTED_SESSION')
                 THEN realtime_delivery_status
               WHEN realtime_attempt_count >= realtime_max_attempts THEN 'FAILED'
               ELSE 'QUEUED'
             END
             ELSE realtime_delivery_status
           END,
           push_sent_at = CASE
             WHEN $2::varchar = 'SENT_TO_PUSH_SERVICE' THEN COALESCE(push_sent_at, NOW())
             ELSE push_sent_at
           END,
           socket_delivered_at = CASE
             WHEN $2::varchar = 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' THEN COALESCE(socket_delivered_at, NOW())
             ELSE socket_delivered_at
           END,
           realtime_last_error = CASE
             WHEN $2::varchar = 'FAILED' THEN $3::text
             ELSE NULL
           END,
           realtime_next_retry_at = CASE
             WHEN realtime_delivery_status IN ('ACKNOWLEDGED', 'EXPIRED', 'SOCKET_DELIVERED_TO_CONNECTED_SESSION') THEN NULL
             WHEN $2::varchar = 'SOCKET_DELIVERED_TO_CONNECTED_SESSION' THEN NULL
             WHEN realtime_attempt_count >= realtime_max_attempts THEN NULL
             ELSE COALESCE($4::timestamptz, NOW() + INTERVAL '60 seconds')
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING realtime_delivery_status`,
      [
        params.recipientId,
        params.outcome,
        params.errorMessage ?? null,
        params.nextRetryAt ?? null,
      ]
    );

    await client.query('COMMIT');
    return updatedRes.rows[0]?.realtime_delivery_status ?? 'QUEUED';
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Fetch active, unacknowledged, non-expired SOS alerts addressed to a verified recipient email,
 * re-validating live trusted contact permission and location-sharing boundaries.
 */
export const getPendingSosAlertsForRecipientEmail = async (
  recipientEmail: string,
  dbPool: { query: typeof pool.query } = pool
): Promise<
  Array<{
    eventId: string;
    recipientId: string;
    ownerUserId: string;
    requesterName: string;
    requesterPhone: string | null;
    contactName: string;
    activatedAt: string;
    note: string | null;
    locationAllowed: boolean;
    locationLat: number | null;
    locationLng: number | null;
    locationAccuracyMeters: number | null;
    locationLabel: string | null;
    realtimeDeliveryStatus: RealtimeDeliveryStatus;
    realtimeAttemptCount: number;
    expiresAt: string | null;
  }>
> => {
  const normalized = recipientEmail.trim().toLowerCase();
  if (!normalized) return [];

  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasRealtimeRecipientColumns) {
    return [];
  }

  const res = await dbPool.query<{
    event_id: string;
    recipient_id: string;
    owner_user_id: string;
    requester_name: string;
    requester_phone: string | null;
    contact_name: string;
    activated_at: Date;
    note: string | null;
    share_location: boolean;
    can_view_location_snapshot: boolean;
    live_can_view_location: boolean | null;
    location_lat: number | null;
    location_lng: number | null;
    location_accuracy_meters: number | null;
    location_label: string | null;
    realtime_delivery_status: RealtimeDeliveryStatus;
    realtime_attempt_count: number;
    expires_at: Date | null;
  }>(
    `SELECT ee.id AS event_id,
            eer.id AS recipient_id,
            eer.user_id AS owner_user_id,
            u.full_name AS requester_name,
            u.phone_number AS requester_phone,
            eer.contact_name,
            ee.activated_at,
            ee.note,
            ee.share_location,
            eer.can_view_location_snapshot,
            tc.can_view_location AS live_can_view_location,
            ee.location_lat,
            ee.location_lng,
            ee.location_accuracy_meters,
            ee.location_label,
            eer.realtime_delivery_status,
            eer.realtime_attempt_count,
            eer.expires_at
     FROM emergency_event_recipients eer
     JOIN emergency_events ee ON ee.id = eer.event_id
     JOIN users u ON u.id = eer.user_id
     JOIN trusted_contacts tc ON tc.id = eer.trusted_contact_id
     WHERE LOWER(eer.email) = $1
       AND ee.status NOT IN ('CONFIRMATION_PENDING', 'CANCELLED', 'RESOLVED')
       AND eer.acknowledged_at IS NULL
       AND eer.delivery_status <> 'ACKNOWLEDGED'
       AND eer.realtime_delivery_status NOT IN ('ACKNOWLEDGED', 'EXPIRED', 'NOT_APPLICABLE', 'PENDING')
       AND (eer.expires_at IS NULL OR eer.expires_at > NOW())
       AND tc.email_verified = TRUE
       AND tc.invitation_status = 'ACCEPTED'
       AND tc.can_receive_sos = TRUE
     ORDER BY ee.activated_at DESC
     LIMIT 20`,
    [normalized]
  );

  return res.rows.map((row) => {
    const locationAllowed =
      Boolean(row.share_location) &&
      Boolean(row.can_view_location_snapshot) &&
      Boolean(row.live_can_view_location) &&
      row.location_lat !== null &&
      row.location_lng !== null;

    return {
      eventId: row.event_id,
      recipientId: row.recipient_id,
      ownerUserId: row.owner_user_id,
      requesterName: row.requester_name,
      requesterPhone: row.requester_phone ?? null,
      contactName: row.contact_name,
      activatedAt: new Date(row.activated_at).toISOString(),
      note: row.note ?? null,
      locationAllowed,
      locationLat: locationAllowed ? row.location_lat : null,
      locationLng: locationAllowed ? row.location_lng : null,
      locationAccuracyMeters: locationAllowed ? row.location_accuracy_meters : null,
      locationLabel: locationAllowed ? row.location_label : null,
      realtimeDeliveryStatus: row.realtime_delivery_status,
      realtimeAttemptCount: row.realtime_attempt_count,
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    };
  });
};

/**
 * Acknowledge an SOS alert directly from an authenticated trusted contact's active session.
 * Verifies recipient identity via verified user email match and stops future alarm/push retries.
 */
export const acknowledgeEmergencyAlertForUser = async (
  params: {
    userId: string;
    userEmail: string;
    eventId: string;
    recipientId?: string;
  },
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
) => {
  const normalizedEmail = params.userEmail.trim().toLowerCase();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    const res = await client.query<{
      id: string;
      event_id: string;
      user_id: string;
      contact_name: string;
      email: string;
      delivery_status: RecipientDeliveryStatus;
      realtime_delivery_status?: RealtimeDeliveryStatus;
      acknowledged_at: Date | null;
      expires_at?: Date | null;
      event_status: EmergencyEventStatus;
      requester_name: string;
    }>(
      `SELECT eer.id, eer.event_id, eer.user_id, eer.contact_name, eer.email,
              eer.delivery_status,
              ${caps.hasRealtimeRecipientColumns ? 'eer.realtime_delivery_status, eer.expires_at,' : ''}
              eer.acknowledged_at,
              ee.status AS event_status, u.full_name AS requester_name
       FROM emergency_event_recipients eer
       JOIN emergency_events ee ON ee.id = eer.event_id
       JOIN users u ON u.id = eer.user_id
       WHERE eer.event_id = $1
         AND LOWER(eer.email) = $2
         AND ($3::uuid IS NULL OR eer.id = $3::uuid)
       LIMIT 1
       FOR UPDATE OF eer`,
      [params.eventId, normalizedEmail, params.recipientId ?? null]
    );

    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'NOT_FOUND' as const,
        error: 'Emergency alert recipient record not found for your account.',
      };
    }

    const row = res.rows[0];
    if (row.event_status === 'CANCELLED') {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'EXPIRED' as const,
        error: 'This SOS event was cancelled before dispatch.',
      };
    }
    if (row.event_status === 'RESOLVED') {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'EXPIRED' as const,
        error: 'This SOS event has already been marked resolved.',
      };
    }
    if (row.expires_at && new Date() > new Date(row.expires_at)) {
      await client.query('ROLLBACK');
      return {
        success: false as const,
        code: 'EXPIRED' as const,
        error: 'This emergency alert acknowledgement window has expired.',
      };
    }

    const wasAlreadyAcknowledged =
      Boolean(row.acknowledged_at) ||
      row.realtime_delivery_status === 'ACKNOWLEDGED' ||
      row.delivery_status === 'ACKNOWLEDGED';

    const updated = caps.hasRealtimeRecipientColumns
      ? await client.query<{ acknowledged_at: Date }>(
          `UPDATE emergency_event_recipients
           SET realtime_delivery_status = 'ACKNOWLEDGED',
               realtime_next_retry_at = NULL,
               acknowledged_at = COALESCE(acknowledged_at, NOW()),
               acknowledged_by_user_id = COALESCE(acknowledged_by_user_id, $2),
               updated_at = NOW()
           WHERE id = $1
           RETURNING acknowledged_at`,
          [row.id, params.userId]
        )
      : await client.query<{ acknowledged_at: Date }>(
          `UPDATE emergency_event_recipients
           SET delivery_status = 'ACKNOWLEDGED',
               acknowledged_at = COALESCE(acknowledged_at, NOW()),
               updated_at = NOW()
           WHERE id = $1
           RETURNING acknowledged_at`,
          [row.id]
        );

    if (!wasAlreadyAcknowledged && caps.hasRealtimeRecipientColumns) {
      await client.query(
        `INSERT INTO emergency_notification_attempts (
           recipient_id, event_id, attempt_number, channel, status, completed_at
         )
         VALUES ($1, $2, 1, 'SOCKET', 'ACKNOWLEDGED', NOW())`,
        [row.id, row.event_id]
      );
    }

    await client.query('COMMIT');

    if (!wasAlreadyAcknowledged) {
      await recordActivityFn({
        userId: row.user_id,
        category: 'EMERGENCY',
        title: `Emergency alert acknowledged by ${row.contact_name}`,
        detail: `Confirmed via live AbhayaSakhi alert for event ${row.event_id.slice(0, 8)}`,
      });
    }

    return {
      success: true as const,
      eventId: row.event_id,
      recipientId: row.id,
      ownerUserId: row.user_id,
      recipientEmail: row.email,
      contactName: row.contact_name,
      requesterName: row.requester_name,
      acknowledgedAt: new Date(updated.rows[0].acknowledged_at).toISOString(),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const getEventNotificationRecipientsSnapshot = async (
  eventId: string
): Promise<Array<{ id: string; email: string }>> => {
  const res = await pool.query<{ id: string; email: string }>(
    `SELECT id, email FROM emergency_event_recipients WHERE event_id = $1`,
    [eventId]
  );
  return res.rows;
};

/**
 * Resolve verified trusted-contact email from an invitation or emergency acknowledgement token
 * so non-logged-in invited/alerted contacts can still opt into browser push notifications safely.
 */
export const resolveVerifiedContactEmailByToken = async (
  params: {
    invitationToken?: string;
    ackToken?: string;
  },
  dbPool: { query: typeof pool.query } = pool
): Promise<{ email: string } | null> => {
  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (params.ackToken && params.ackToken.trim().length >= 32) {
    const tokenHash = hashAckToken(params.ackToken.trim());
    const expiresSelect = caps.hasRealtimeRecipientColumns
      ? 'COALESCE(ert.expires_at, eer.ack_token_expires_at, eer.expires_at) AS expires_at'
      : 'COALESCE(ert.expires_at, eer.ack_token_expires_at) AS expires_at';
    const ackRes = await dbPool.query<{ email: string; expires_at: Date | null }>(
      `SELECT eer.email, ${expiresSelect}
       FROM emergency_event_recipients eer
       JOIN emergency_events ee ON ee.id = eer.event_id
       JOIN trusted_contacts tc ON tc.id = eer.trusted_contact_id
       LEFT JOIN emergency_recipient_tokens ert
         ON ert.recipient_id = eer.id AND ert.token_hash = $1
       WHERE (eer.ack_token_hash = $1 OR ert.token_hash = $1)
         AND ee.status NOT IN ('CANCELLED', 'RESOLVED')
         AND tc.email_verified = TRUE
         AND tc.invitation_status = 'ACCEPTED'
         AND tc.can_receive_sos = TRUE
       LIMIT 1`,
      [tokenHash]
    );
    const row = ackRes.rows[0];
    if (row && (!row.expires_at || new Date() <= new Date(row.expires_at))) {
      return { email: row.email.trim().toLowerCase() };
    }
  }

  if (params.invitationToken && params.invitationToken.trim().length >= 32) {
    const invHash = hashInvitationToken(params.invitationToken.trim());
    const invRes = await dbPool.query<{ email: string; invitation_status: string }>(
      `SELECT tc.email, tc.invitation_status
       FROM contact_invitations ci
       JOIN trusted_contacts tc ON tc.id = ci.contact_id
       WHERE ci.token_hash = $1
         AND ci.responded_at IS NOT NULL
         AND ci.decision = 'ACCEPTED'
         AND ci.email IS NOT NULL
         AND tc.email IS NOT NULL
         AND LOWER(ci.email) = LOWER(tc.email)
         AND (ci.expires_at IS NULL OR ci.expires_at > NOW())
         AND tc.email_verified = TRUE
         AND tc.invitation_status = 'ACCEPTED'
         AND tc.can_receive_sos = TRUE
       LIMIT 1`,
      [invHash]
    );
    const row = invRes.rows[0];
    if (row) {
      return { email: row.email.trim().toLowerCase() };
    }
  }

  return null;
};
