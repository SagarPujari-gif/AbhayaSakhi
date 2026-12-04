import crypto from 'crypto';
import { pool } from '../config/database';
import { env } from '../config/env';
import { getEmergencySchemaCapabilities } from './emergency.model';
import { recordUserActivity } from './workspace.model';

export const NEARBY_HELPER_MAX_RADIUS_METERS = 1000;
export const NEARBY_HELP_REQUEST_TTL_MINUTES = 30;
export const NEARBY_HELPER_STANDBY_MAX_AGE_HOURS = 4;

export type HelperVerificationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type HelperAvailabilityStatus = 'OFFLINE' | 'AVAILABLE' | 'BUSY';
export type NearbyHelpRequestStatus = 'SEARCHING' | 'ACCEPTED' | 'CANCELLED' | 'RESOLVED' | 'EXPIRED';
export type NearbyHelpOfferStatus = 'NOTIFIED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'REVOKED';
export type HelperPushDeliveryStatus =
  | 'NOT_ATTEMPTED'
  | 'QUEUED'
  | 'ACCEPTED_BY_PUSH_SERVICE'
  | 'FAILED'
  | 'EXPIRED'
  | 'UNCONFIGURED'
  | 'NO_SUBSCRIPTION';

export const normalizeHelperVerificationStatus = (
  raw: string | null | undefined
): HelperVerificationStatus => {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'APPROVED' || upper === 'VERIFIED') return 'APPROVED';
  if (upper === 'REJECTED' || upper === 'SUSPENDED') return 'REJECTED';
  return 'PENDING';
};

export interface NearbyHelperProfileDTO {
  userId: string;
  optedIn: boolean;
  verificationStatus: HelperVerificationStatus;
  availabilityStatus: HelperAvailabilityStatus;
  hasStandbyLocation: boolean;
  standbyFresh: boolean;
  locationUpdatedAt: string | null;
  consentAcceptedAt: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  reviewNote: string | null;
  schemaReady: boolean;
}

export interface AdminHelperApplicationDTO {
  userId: string;
  fullName: string;
  email: string;
  accountVerified: boolean;
  optedIn: boolean;
  verificationStatus: HelperVerificationStatus;
  availabilityStatus: HelperAvailabilityStatus;
  hasStandbyLocation: boolean;
  standbyFresh: boolean;
  locationUpdatedAt: string | null;
  consentAcceptedAt: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

export interface NearbyHelpRequestOwnerViewDTO {
  id: string;
  eventId: string;
  status: NearbyHelpRequestStatus;
  radiusMeters: number;
  helperNotifiedCount: number;
  declinedCount: number;
  pushAcceptedCount: number;
  pushUnavailableCount: number;
  pushFailedCount: number;
  shareOwnerName: boolean;
  shareOwnerPhone: boolean;
  sharePreciseLocationAfterAccept: boolean;
  acceptedHelper: {
    userId: string;
    firstName: string;
    acceptedAt: string;
    helperNote: string | null;
  } | null;
  expiresAt: string;
  createdAt: string;
  noHelpersMessage: string | null;
  messages: NearbyHelpMessageDTO[];
}

export interface NearbyHelpOfferHelperViewDTO {
  offerId: string;
  requestId: string;
  status: NearbyHelpOfferStatus;
  requestStatus: NearbyHelpRequestStatus;
  distanceMeters: number;
  approximateAreaLabel: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  ownerDisplayName: string | null;
  ownerPhone: string | null;
  preciseLocation: {
    lat: number;
    lng: number;
    accuracyMeters: number | null;
    updatedAt: string;
  } | null;
  messages: NearbyHelpMessageDTO[];
}

export interface NearbyHelpMessageDTO {
  id: string;
  senderRole: 'OWNER' | 'HELPER';
  senderLabel: string;
  message: string;
  createdAt: string;
}

const calcHaversineMeters = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const formatCoarseDistanceLabel = (distanceMeters: number): string => {
  const rounded = Math.max(50, Math.min(1000, Math.round(distanceMeters / 50) * 50));
  return `Approx. ${rounded} m away (within 1 km zone)`;
};

const hashHelperAccessToken = (token: string): string =>
  crypto
    .createHmac('sha256', env.OTP_SECRET)
    .update(`nearby-helper:${token.trim()}`)
    .digest('hex');

const firstNameOnly = (fullName: string): string => {
  const first = fullName.trim().split(/\s+/)[0] || 'AbhayaSakhi User';
  return first.slice(0, 40);
};

const isStandbyTimestampFresh = (updatedAt: Date | string | null | undefined): boolean => {
  if (!updatedAt) return false;
  const ageMs = Date.now() - new Date(updatedAt).getTime();
  return ageMs >= 0 && ageMs <= NEARBY_HELPER_STANDBY_MAX_AGE_HOURS * 60 * 60 * 1000;
};

const isUsableGpsCoordinate = (
  lat: number | null | undefined,
  lng: number | null | undefined,
  accuracyMeters?: number | null
): boolean => {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat === 0 && lng === 0) return false;
  if (typeof accuracyMeters === 'number' && (!Number.isFinite(accuracyMeters) || accuracyMeters > 5000)) {
    return false;
  }
  return true;
};

const safeRecordHelperProfileAudit = async (params: {
  targetUserId: string;
  actorUserId: string | null;
  action: string;
  previousVerificationStatus: string | null;
  nextVerificationStatus: string | null;
  previousAvailabilityStatus: string | null;
  nextAvailabilityStatus: string | null;
  note?: string | null;
}): Promise<void> => {
  try {
    await pool.query(
      `INSERT INTO nearby_helper_profile_audits (
         target_user_id, actor_user_id, action,
         previous_verification_status, next_verification_status,
         previous_availability_status, next_availability_status, note
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        params.targetUserId,
        params.actorUserId,
        params.action,
        params.previousVerificationStatus,
        params.nextVerificationStatus,
        params.previousAvailabilityStatus,
        params.nextAvailabilityStatus,
        params.note ?? null,
      ]
    );
  } catch {
    // Graceful no-op if profile audit table was not yet migrated on older local DBs
  }
};

export const getNearbyHelperProfile = async (
  userId: string
): Promise<NearbyHelperProfileDTO> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) {
    return {
      userId,
      optedIn: false,
      verificationStatus: 'PENDING',
      availabilityStatus: 'OFFLINE',
      hasStandbyLocation: false,
      standbyFresh: false,
      locationUpdatedAt: null,
      consentAcceptedAt: null,
      verifiedByName: null,
      verifiedAt: null,
      reviewNote: null,
      schemaReady: false,
    };
  }

  let row:
    | {
        opted_in: boolean;
        verification_status: string;
        availability_status: HelperAvailabilityStatus;
        last_lat: number | null;
        last_lng: number | null;
        location_updated_at: Date | null;
        consent_accepted_at: Date | null;
        verified_at: Date | null;
        verified_by_name?: string | null;
        review_note?: string | null;
      }
    | undefined;

  try {
    const res = await pool.query(
      `SELECT nhp.opted_in, nhp.verification_status, nhp.availability_status, nhp.last_lat, nhp.last_lng,
              nhp.location_updated_at, nhp.consent_accepted_at, nhp.verified_at,
              nhp.review_note, verifier.full_name AS verified_by_name
       FROM nearby_helper_profiles nhp
       LEFT JOIN users verifier ON verifier.id = nhp.verified_by
       WHERE nhp.user_id = $1
       LIMIT 1`,
      [userId]
    );
    row = res.rows[0];
  } catch {
    const fallbackRes = await pool.query(
      `SELECT nhp.opted_in, nhp.verification_status, nhp.availability_status, nhp.last_lat, nhp.last_lng,
              nhp.location_updated_at, nhp.consent_accepted_at, nhp.verified_at,
              verifier.full_name AS verified_by_name
       FROM nearby_helper_profiles nhp
       LEFT JOIN users verifier ON verifier.id = nhp.verified_by
       WHERE nhp.user_id = $1
       LIMIT 1`,
      [userId]
    );
    row = fallbackRes.rows[0];
  }

  if (!row) {
    return {
      userId,
      optedIn: false,
      verificationStatus: 'PENDING',
      availabilityStatus: 'OFFLINE',
      hasStandbyLocation: false,
      standbyFresh: false,
      locationUpdatedAt: null,
      consentAcceptedAt: null,
      verifiedByName: null,
      verifiedAt: null,
      reviewNote: null,
      schemaReady: true,
    };
  }

  const hasStandbyLocation = row.last_lat !== null && row.last_lng !== null;

  return {
    userId,
    optedIn: Boolean(row.opted_in),
    verificationStatus: normalizeHelperVerificationStatus(row.verification_status),
    availabilityStatus: row.availability_status,
    hasStandbyLocation,
    standbyFresh: hasStandbyLocation && isStandbyTimestampFresh(row.location_updated_at),
    locationUpdatedAt: row.location_updated_at
      ? new Date(row.location_updated_at).toISOString()
      : null,
    consentAcceptedAt: row.consent_accepted_at
      ? new Date(row.consent_accepted_at).toISOString()
      : null,
    verifiedByName: row.verified_by_name ?? null,
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    reviewNote: row.review_note ?? null,
    schemaReady: true,
  };
};

export const upsertNearbyHelperProfile = async (
  userId: string,
  params: {
    optedIn: boolean;
    availabilityStatus: HelperAvailabilityStatus;
    consentAccepted: boolean;
    lat?: number | null;
    lng?: number | null;
    accuracyMeters?: number | null;
    clearLocation?: boolean;
  }
): Promise<
  | { success: true; profile: NearbyHelperProfileDTO }
  | { success: false; statusCode: number; error: string }
> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) {
    return {
      success: false,
      statusCode: 503,
      error: 'Nearby Verified Helper service is not yet active on the database.',
    };
  }

  if (params.optedIn && !params.consentAccepted) {
    return {
      success: false,
      statusCode: 400,
      error: 'Explicit consent is required before opting in as a Nearby Verified Helper.',
    };
  }

  const userRes = await pool.query<{ is_verified: boolean; role: string }>(
    `SELECT is_verified, role FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (userRes.rows.length === 0 || !userRes.rows[0].is_verified) {
    return {
      success: false,
      statusCode: 403,
      error: 'A verified AbhayaSakhi account is required.',
    };
  }

  const userRole = userRes.rows[0].role;
  const existing = await pool.query<{
    verification_status: string;
    availability_status: HelperAvailabilityStatus;
    last_lat: number | null;
    last_lng: number | null;
    location_updated_at: Date | null;
  }>(
    `SELECT verification_status, availability_status, last_lat, last_lng, location_updated_at
     FROM nearby_helper_profiles
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );

  const prevRow = existing.rows[0];
  // Normal USER accounts start PENDING until explicitly approved by Moderator/Admin.
  const currentVerification: HelperVerificationStatus = prevRow
    ? normalizeHelperVerificationStatus(prevRow.verification_status)
    : userRole === 'ADMIN' || userRole === 'MODERATOR'
      ? 'APPROVED'
      : 'PENDING';

  const coordsProvided =
    params.lat !== undefined && params.lat !== null && params.lng !== undefined && params.lng !== null;
  if (coordsProvided && !isUsableGpsCoordinate(params.lat, params.lng, params.accuracyMeters)) {
    return {
      success: false,
      statusCode: 400,
      error: 'Please provide an accurate GPS standby location (accuracy <= 5 km required).',
    };
  }

  const hasValidIncomingCoords =
    coordsProvided && isUsableGpsCoordinate(params.lat, params.lng, params.accuracyMeters);

  const effectiveAvailability: HelperAvailabilityStatus = params.optedIn
    ? params.availabilityStatus
    : 'OFFLINE';

  if (params.optedIn && effectiveAvailability === 'AVAILABLE') {
    if (currentVerification !== 'APPROVED') {
      return {
        success: false,
        statusCode: 403,
        error: 'Moderator or administrator approval is required before switching to AVAILABLE.',
      };
    }

    const hasExistingFreshGps =
      !params.clearLocation &&
      prevRow?.last_lat !== null &&
      prevRow?.last_lat !== undefined &&
      prevRow?.last_lng !== null &&
      prevRow?.last_lng !== undefined &&
      isStandbyTimestampFresh(prevRow?.location_updated_at);

    if (!hasValidIncomingCoords && !hasExistingFreshGps) {
      return {
        success: false,
        statusCode: 400,
        error:
          'A recent GPS standby check-in (within 4 hours) is required before setting status to AVAILABLE.',
      };
    }
  }

  await pool.query(
    `INSERT INTO nearby_helper_profiles (
       user_id, opted_in, verification_status, availability_status,
       last_lat, last_lng, last_accuracy_meters, location_updated_at,
       consent_accepted_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       opted_in = EXCLUDED.opted_in,
       availability_status = EXCLUDED.availability_status,
       last_lat = CASE
         WHEN $10::boolean THEN NULL
         WHEN $5::double precision IS NOT NULL THEN EXCLUDED.last_lat
         ELSE nearby_helper_profiles.last_lat
       END,
       last_lng = CASE
         WHEN $10::boolean THEN NULL
         WHEN $6::double precision IS NOT NULL THEN EXCLUDED.last_lng
         ELSE nearby_helper_profiles.last_lng
       END,
       last_accuracy_meters = CASE
         WHEN $10::boolean THEN NULL
         WHEN $5::double precision IS NOT NULL THEN EXCLUDED.last_accuracy_meters
         ELSE nearby_helper_profiles.last_accuracy_meters
       END,
       location_updated_at = CASE
         WHEN $10::boolean THEN NULL
         WHEN $5::double precision IS NOT NULL THEN NOW()
         ELSE nearby_helper_profiles.location_updated_at
       END,
       consent_accepted_at = CASE
         WHEN EXCLUDED.opted_in = FALSE THEN NULL
         ELSE COALESCE(nearby_helper_profiles.consent_accepted_at, EXCLUDED.consent_accepted_at)
       END,
       updated_at = NOW()`,
    [
      userId,
      params.optedIn,
      currentVerification,
      effectiveAvailability,
      hasValidIncomingCoords ? params.lat : null,
      hasValidIncomingCoords ? params.lng : null,
      hasValidIncomingCoords ? (params.accuracyMeters ?? null) : null,
      hasValidIncomingCoords ? new Date() : null,
      params.optedIn ? new Date() : null,
      Boolean(params.clearLocation || !params.optedIn),
    ]
  );

  await safeRecordHelperProfileAudit({
    targetUserId: userId,
    actorUserId: userId,
    action: !params.optedIn
      ? 'HELPER_OPTED_OUT'
      : hasValidIncomingCoords
        ? 'HELPER_STANDBY_GPS_UPDATED'
        : 'HELPER_PROFILE_UPDATED',
    previousVerificationStatus: prevRow?.verification_status ?? null,
    nextVerificationStatus: currentVerification,
    previousAvailabilityStatus: prevRow?.availability_status ?? null,
    nextAvailabilityStatus: effectiveAvailability,
    note: !params.optedIn ? 'Helper opted out and cleared standby location' : null,
  });

  const profile = await getNearbyHelperProfile(userId);
  return { success: true, profile };
};

export const setHelperVerificationByAdmin = async (
  adminUserId: string,
  targetUserId: string,
  verificationStatus: string,
  reviewNote?: string | null
): Promise<NearbyHelperProfileDTO | null> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) {
    return null;
  }

  const normalizedStatus = normalizeHelperVerificationStatus(verificationStatus);
  const existing = await pool.query<{
    verification_status: string;
    availability_status: string;
  }>(
    `SELECT verification_status, availability_status FROM nearby_helper_profiles WHERE user_id = $1 LIMIT 1`,
    [targetUserId]
  );
  const prevRow = existing.rows[0];
  const cleanNote = reviewNote ? reviewNote.trim().slice(0, 300) : null;

  try {
    await pool.query(
      `INSERT INTO nearby_helper_profiles (
         user_id, opted_in, verification_status, verified_by, verified_at, review_note, availability_status
       )
       VALUES ($1, FALSE, $2, $3, NOW(), $4, 'OFFLINE')
       ON CONFLICT (user_id) DO UPDATE SET
         verification_status = EXCLUDED.verification_status,
         verified_by = $3,
         verified_at = NOW(),
         review_note = COALESCE($4, nearby_helper_profiles.review_note),
         availability_status = CASE WHEN $2 <> 'APPROVED' THEN 'OFFLINE' ELSE nearby_helper_profiles.availability_status END,
         updated_at = NOW()`,
      [targetUserId, normalizedStatus, adminUserId, cleanNote]
    );
  } catch {
    const legacyFallback = normalizedStatus === 'APPROVED' ? 'APPROVED' : normalizedStatus;
    await pool.query(
      `INSERT INTO nearby_helper_profiles (
         user_id, opted_in, verification_status, verified_by, verified_at, availability_status
       )
       VALUES ($1, FALSE, $2, $3, NOW(), 'OFFLINE')
       ON CONFLICT (user_id) DO UPDATE SET
         verification_status = EXCLUDED.verification_status,
         verified_by = $3,
         verified_at = NOW(),
         availability_status = CASE WHEN $2 <> 'APPROVED' THEN 'OFFLINE' ELSE nearby_helper_profiles.availability_status END,
         updated_at = NOW()`,
      [targetUserId, legacyFallback, adminUserId]
    );
  }

  await safeRecordHelperProfileAudit({
    targetUserId,
    actorUserId: adminUserId,
    action: `ADMIN_SET_${normalizedStatus}`,
    previousVerificationStatus: prevRow?.verification_status ?? null,
    nextVerificationStatus: normalizedStatus,
    previousAvailabilityStatus: prevRow?.availability_status ?? null,
    nextAvailabilityStatus:
      normalizedStatus !== 'APPROVED' ? 'OFFLINE' : (prevRow?.availability_status ?? 'OFFLINE'),
    note: cleanNote,
  });

  return getNearbyHelperProfile(targetUserId);
};

export const listAdminHelperApplications = async (params?: {
  status?: 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED';
  limit?: number;
  offset?: number;
}): Promise<{ schemaReady: boolean; applications: AdminHelperApplicationDTO[] }> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) {
    return { schemaReady: false, applications: [] };
  }

  const statusFilter = params?.status ?? 'ALL';
  const limit = Math.min(Math.max(params?.limit ?? 50, 1), 100);
  const offset = Math.max(params?.offset ?? 0, 0);

  const whereClause =
    statusFilter === 'ALL'
      ? ''
      : statusFilter === 'APPROVED'
        ? `WHERE nhp.verification_status IN ('APPROVED', 'VERIFIED')`
        : statusFilter === 'REJECTED'
          ? `WHERE nhp.verification_status IN ('REJECTED', 'SUSPENDED')`
          : `WHERE nhp.verification_status = 'PENDING'`;

  const res = await pool.query<{
    user_id: string;
    full_name: string;
    email: string;
    is_verified: boolean;
    opted_in: boolean;
    verification_status: string;
    availability_status: HelperAvailabilityStatus;
    last_lat: number | null;
    last_lng: number | null;
    location_updated_at: Date | null;
    consent_accepted_at: Date | null;
    verified_at: Date | null;
    verified_by_name: string | null;
    review_note: string | null;
    created_at: Date;
  }>(
    `SELECT nhp.user_id, u.full_name, u.email, u.is_verified,
            nhp.opted_in, nhp.verification_status, nhp.availability_status,
            nhp.last_lat, nhp.last_lng, nhp.location_updated_at, nhp.consent_accepted_at,
            nhp.verified_at, verifier.full_name AS verified_by_name, nhp.review_note, nhp.created_at
     FROM nearby_helper_profiles nhp
     JOIN users u ON u.id = nhp.user_id
     LEFT JOIN users verifier ON verifier.id = nhp.verified_by
     ${whereClause}
     ORDER BY
       CASE WHEN nhp.verification_status = 'PENDING' AND nhp.opted_in = TRUE THEN 0 ELSE 1 END ASC,
       nhp.updated_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  return {
    schemaReady: true,
    applications: res.rows.map((r) => {
      const hasStandbyLocation = r.last_lat !== null && r.last_lng !== null;
      return {
        userId: r.user_id,
        fullName: r.full_name,
        email: r.email,
        accountVerified: Boolean(r.is_verified),
        optedIn: Boolean(r.opted_in),
        verificationStatus: normalizeHelperVerificationStatus(r.verification_status),
        availabilityStatus: r.availability_status,
        hasStandbyLocation,
        standbyFresh: hasStandbyLocation && isStandbyTimestampFresh(r.location_updated_at),
        locationUpdatedAt: r.location_updated_at
          ? new Date(r.location_updated_at).toISOString()
          : null,
        consentAcceptedAt: r.consent_accepted_at
          ? new Date(r.consent_accepted_at).toISOString()
          : null,
        verifiedByName: r.verified_by_name ?? null,
        verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : null,
        reviewNote: r.review_note ?? null,
        createdAt: new Date(r.created_at).toISOString(),
      };
    }),
  };
};

export interface MatchedHelperNotificationTarget {
  offerId: string;
  helperUserId: string;
  helperEmail: string;
  helperName: string;
  distanceMeters: number;
  approximateAreaLabel: string;
  expiresAt: string;
}

export const createNearbyHelpRequestForEvent = async (
  ownerUserId: string,
  params: {
    eventId: string;
    lat: number;
    lng: number;
    accuracyMeters?: number | null;
    shareOwnerName: boolean;
    shareOwnerPhone: boolean;
    sharePreciseLocationAfterAccept: boolean;
    consentAccepted: boolean;
  },
  dbPool: { connect: typeof pool.connect; query?: typeof pool.query } = pool,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | {
      success: true;
      alreadyExists: boolean;
      request: NearbyHelpRequestOwnerViewDTO;
      notifiedHelpers: MatchedHelperNotificationTarget[];
    }
  | { success: false; statusCode: number; error: string }
> => {
  if (!params.consentAccepted) {
    return {
      success: false,
      statusCode: 400,
      error: 'Explicit consent is required before requesting help from nearby verified helpers.',
    };
  }

  if (!isUsableGpsCoordinate(params.lat, params.lng, params.accuracyMeters)) {
    return {
      success: false,
      statusCode: 400,
      error: 'A valid current GPS fix (accuracy <= 5 km) is required to match nearby helpers within 1 km.',
    };
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, dbPool === pool);
    if (!caps.hasNearbyHelpTables) {
      await client.query('ROLLBACK');
      return {
        success: false,
        statusCode: 503,
        error:
          'Nearby Verified Helper assistance is temporarily unavailable on the server. Your trusted contacts can still receive your SOS.',
      };
    }

    const evRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM emergency_events WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [params.eventId, ownerUserId]
    );
    if (evRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, statusCode: 404, error: 'Emergency event not found.' };
    }
    const evStatus = evRes.rows[0].status;
    if (evStatus === 'RESOLVED' || evStatus === 'CANCELLED' || evStatus === 'CONFIRMATION_PENDING') {
      await client.query('ROLLBACK');
      return {
        success: false,
        statusCode: 400,
        error: `Nearby helper alerts require a confirmed active SOS event (current state: ${evStatus}).`,
      };
    }

    const existingReq = await client.query<{ id: string }>(
      `SELECT id FROM nearby_help_requests
       WHERE event_id = $1 AND status IN ('SEARCHING', 'ACCEPTED')
       ORDER BY created_at DESC LIMIT 1`,
      [params.eventId]
    );
    if (existingReq.rows.length > 0) {
      await client.query('COMMIT');
      const existingView = await getOwnerNearbyHelpRequestByEvent(ownerUserId, params.eventId);
      return {
        success: true,
        alreadyExists: true,
        request: existingView!,
        notifiedHelpers: [],
      };
    }

    const candidatesRes = await client.query<{
      user_id: string;
      email: string;
      full_name: string;
      last_lat: number;
      last_lng: number;
    }>(
      `SELECT nhp.user_id, u.email, u.full_name, nhp.last_lat, nhp.last_lng
       FROM nearby_helper_profiles nhp
       JOIN users u ON u.id = nhp.user_id
       WHERE nhp.user_id <> $1
         AND u.is_verified = TRUE
         AND nhp.opted_in = TRUE
         AND nhp.verification_status IN ('APPROVED', 'VERIFIED')
         AND nhp.availability_status = 'AVAILABLE'
         AND nhp.last_lat IS NOT NULL
         AND nhp.last_lng IS NOT NULL
         AND nhp.location_updated_at > NOW() - INTERVAL '${NEARBY_HELPER_STANDBY_MAX_AGE_HOURS} hours'`,
      [ownerUserId]
    );

    const matched = candidatesRes.rows
      .map((c) => ({
        ...c,
        distanceMeters: Math.round(calcHaversineMeters(params.lat, params.lng, c.last_lat, c.last_lng)),
      }))
      .filter((c) => c.distanceMeters <= NEARBY_HELPER_MAX_RADIUS_METERS)
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, 10);

    const expiresAt = new Date(Date.now() + NEARBY_HELP_REQUEST_TTL_MINUTES * 60 * 1000);

    const reqInsert = await client.query<{
      id: string;
      event_id: string;
      status: NearbyHelpRequestStatus;
      radius_meters: number;
      helper_notified_count: number;
      share_owner_name: boolean;
      share_owner_phone: boolean;
      share_precise_location_after_accept: boolean;
      expires_at: Date;
      created_at: Date;
    }>(
      `INSERT INTO nearby_help_requests (
         event_id, owner_user_id, status, radius_meters,
         request_lat, request_lng, request_accuracy_meters,
         share_owner_name, share_owner_phone, share_precise_location_after_accept,
         helper_notified_count, expires_at
       )
       VALUES ($1, $2, 'SEARCHING', 1000, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, event_id, status, radius_meters, helper_notified_count,
                 share_owner_name, share_owner_phone, share_precise_location_after_accept,
                 expires_at, created_at`,
      [
        params.eventId,
        ownerUserId,
        params.lat,
        params.lng,
        params.accuracyMeters ?? null,
        params.shareOwnerName,
        params.shareOwnerPhone,
        params.sharePreciseLocationAfterAccept,
        matched.length,
        expiresAt,
      ]
    );

    const reqRow = reqInsert.rows[0];
    await client.query(
      `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
       VALUES ($1, $2, 'REQUEST_CREATED', $3)`,
      [
        reqRow.id,
        ownerUserId,
        `Requested nearby verified helpers within 1000m (matched ${matched.length}).`,
      ]
    );

    const notifiedHelpers: MatchedHelperNotificationTarget[] = [];
    for (const helper of matched) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashHelperAccessToken(rawToken);
      const areaLabel = formatCoarseDistanceLabel(helper.distanceMeters);

      const offerInsert = await client.query<{ id: string }>(
        `INSERT INTO nearby_help_offers (
           request_id, helper_user_id, distance_meters, approximate_area_label,
           status, access_token_hash, token_expires_at
         )
         VALUES ($1, $2, $3, $4, 'NOTIFIED', $5, $6)
         RETURNING id`,
        [reqRow.id, helper.user_id, helper.distanceMeters, areaLabel, tokenHash, expiresAt]
      );

      await client.query(
        `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
         VALUES ($1, $2, 'HELPER_NOTIFIED', $3)`,
        [reqRow.id, helper.user_id, `Offer created at ${areaLabel}`]
      );

      notifiedHelpers.push({
        offerId: offerInsert.rows[0].id,
        helperUserId: helper.user_id,
        helperEmail: helper.email,
        helperName: firstNameOnly(helper.full_name),
        distanceMeters: helper.distanceMeters,
        approximateAreaLabel: areaLabel,
        expiresAt: expiresAt.toISOString(),
      });
    }

    await client.query('COMMIT');

    await recordActivityFn({
      userId: ownerUserId,
      category: 'EMERGENCY',
      title:
        matched.length > 0
          ? `Nearby Verified Help requested (${matched.length} within 1 km)`
          : 'Nearby Verified Help checked (0 helpers within 1 km)',
      detail: `SOS event ${params.eventId.slice(0, 8)}`,
    });

    return {
      success: true,
      alreadyExists: false,
      request: {
        id: reqRow.id,
        eventId: reqRow.event_id,
        status: reqRow.status,
        radiusMeters: reqRow.radius_meters,
        helperNotifiedCount: reqRow.helper_notified_count,
        declinedCount: 0,
        pushAcceptedCount: 0,
        pushUnavailableCount: 0,
        pushFailedCount: 0,
        shareOwnerName: reqRow.share_owner_name,
        shareOwnerPhone: reqRow.share_owner_phone,
        sharePreciseLocationAfterAccept: reqRow.share_precise_location_after_accept,
        acceptedHelper: null,
        expiresAt: new Date(reqRow.expires_at).toISOString(),
        createdAt: new Date(reqRow.created_at).toISOString(),
        noHelpersMessage:
          matched.length === 0
            ? 'No verified helpers are currently available in your area. Your trusted contacts can still receive your SOS.'
            : null,
        messages: [],
      },
      notifiedHelpers,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const getOwnerNearbyHelpRequestByEvent = async (
  ownerUserId: string,
  eventId: string
): Promise<NearbyHelpRequestOwnerViewDTO | null> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) return null;

  const res = await pool.query<{
    id: string;
    event_id: string;
    status: NearbyHelpRequestStatus;
    radius_meters: number;
    helper_notified_count: number;
    share_owner_name: boolean;
    share_owner_phone: boolean;
    share_precise_location_after_accept: boolean;
    accepted_helper_user_id: string | null;
    accepted_at: Date | null;
    expires_at: Date;
    created_at: Date;
    helper_name: string | null;
    helper_note: string | null;
  }>(
    `SELECT nhr.id, nhr.event_id, nhr.status, nhr.radius_meters, nhr.helper_notified_count,
            nhr.share_owner_name, nhr.share_owner_phone, nhr.share_precise_location_after_accept,
            nhr.accepted_helper_user_id, nhr.accepted_at, nhr.expires_at, nhr.created_at,
            u.full_name AS helper_name,
            nho.helper_note
     FROM nearby_help_requests nhr
     LEFT JOIN users u ON u.id = nhr.accepted_helper_user_id
     LEFT JOIN nearby_help_offers nho
       ON nho.request_id = nhr.id AND nho.helper_user_id = nhr.accepted_helper_user_id
     WHERE nhr.event_id = $1 AND nhr.owner_user_id = $2
     ORDER BY nhr.created_at DESC
     LIMIT 1`,
    [eventId, ownerUserId]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];

  const msgs = await pool.query<{
    id: string;
    sender_role: 'OWNER' | 'HELPER';
    full_name: string;
    message: string;
    created_at: Date;
  }>(
    `SELECT m.id, m.sender_role, u.full_name, m.message, m.created_at
     FROM nearby_help_messages m
     JOIN users u ON u.id = m.sender_user_id
     WHERE m.request_id = $1
     ORDER BY m.created_at ASC
     LIMIT 50`,
    [row.id]
  );

  const offerStats = await pool.query<{
    declined_count: string;
    push_accepted_count: string;
    push_unavailable_count: string;
    push_failed_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'DECLINED')::text AS declined_count,
       COUNT(*) FILTER (WHERE push_delivery_status = 'ACCEPTED_BY_PUSH_SERVICE')::text AS push_accepted_count,
       COUNT(*) FILTER (WHERE push_delivery_status IN ('UNCONFIGURED', 'NO_SUBSCRIPTION', 'EXPIRED'))::text AS push_unavailable_count,
       COUNT(*) FILTER (WHERE push_delivery_status = 'FAILED')::text AS push_failed_count
     FROM nearby_help_offers
     WHERE request_id = $1`,
    [row.id]
  ).catch(() => ({
    rows: [
      {
        declined_count: '0',
        push_accepted_count: '0',
        push_unavailable_count: '0',
        push_failed_count: '0',
      },
    ],
  }));
  const stats = offerStats.rows[0];

  return {
    id: row.id,
    eventId: row.event_id,
    status: row.status,
    radiusMeters: row.radius_meters,
    helperNotifiedCount: row.helper_notified_count,
    declinedCount: Number(stats?.declined_count ?? 0),
    pushAcceptedCount: Number(stats?.push_accepted_count ?? 0),
    pushUnavailableCount: Number(stats?.push_unavailable_count ?? 0),
    pushFailedCount: Number(stats?.push_failed_count ?? 0),
    shareOwnerName: Boolean(row.share_owner_name),
    shareOwnerPhone: Boolean(row.share_owner_phone),
    sharePreciseLocationAfterAccept: Boolean(row.share_precise_location_after_accept),
    acceptedHelper:
      row.accepted_helper_user_id && row.accepted_at
        ? {
            userId: row.accepted_helper_user_id,
            firstName: firstNameOnly(row.helper_name || 'Verified Helper'),
            acceptedAt: new Date(row.accepted_at).toISOString(),
            helperNote: row.helper_note ?? null,
          }
        : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    noHelpersMessage:
      row.helper_notified_count === 0
        ? 'No verified helpers are currently available in your area. Your trusted contacts can still receive your SOS.'
        : null,
    messages: msgs.rows.map((m) => ({
      id: m.id,
      senderRole: m.sender_role,
      senderLabel: firstNameOnly(m.full_name),
      message: m.message,
      createdAt: new Date(m.created_at).toISOString(),
    })),
  };
};

export const listNearbyHelpOffersForHelper = async (
  helperUserId: string
): Promise<NearbyHelpOfferHelperViewDTO[]> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) return [];

  const profileRes = await pool.query<{
    opted_in: boolean;
    verification_status: HelperVerificationStatus;
  }>(
    `SELECT opted_in, verification_status
     FROM nearby_helper_profiles
     WHERE user_id = $1
     LIMIT 1`,
    [helperUserId]
  );
  const profile = profileRes.rows[0];
  if (
    !profile ||
    !profile.opted_in ||
    normalizeHelperVerificationStatus(profile.verification_status) !== 'APPROVED'
  ) {
    return [];
  }

  const offersRes = await pool.query<{
    offer_id: string;
    request_id: string;
    offer_status: NearbyHelpOfferStatus;
    request_status: NearbyHelpRequestStatus;
    distance_meters: number;
    approximate_area_label: string;
    expires_at: Date;
    created_at: Date;
    responded_at: Date | null;
    share_owner_name: boolean;
    share_owner_phone: boolean;
    share_precise_location_after_accept: boolean;
    owner_name: string;
    owner_phone: string | null;
    event_status: string;
    share_location: boolean;
    location_sharing_state: string | null;
    location_lat: number | null;
    location_lng: number | null;
    location_accuracy_meters: number | null;
    location_updated_at: Date | null;
    request_lat: number;
    request_lng: number;
    request_accuracy_meters: number | null;
  }>(
    `SELECT nho.id AS offer_id,
            nho.request_id,
            nho.status AS offer_status,
            nhr.status AS request_status,
            nho.distance_meters,
            nho.approximate_area_label,
            nhr.expires_at,
            nho.created_at,
            nho.responded_at,
            nhr.share_owner_name,
            nhr.share_owner_phone,
            nhr.share_precise_location_after_accept,
            u.full_name AS owner_name,
            u.phone_number AS owner_phone,
            ee.status AS event_status,
            ee.share_location,
            ${caps.hasLiveLocationColumns ? 'ee.location_sharing_state, ee.location_updated_at,' : 'NULL::varchar AS location_sharing_state, ee.activated_at AS location_updated_at,'}
            ee.location_lat,
            ee.location_lng,
            ee.location_accuracy_meters,
            nhr.request_lat,
            nhr.request_lng,
            nhr.request_accuracy_meters
     FROM nearby_help_offers nho
     JOIN nearby_help_requests nhr ON nhr.id = nho.request_id
     JOIN emergency_events ee ON ee.id = nhr.event_id
     JOIN users u ON u.id = nhr.owner_user_id
     WHERE nho.helper_user_id = $1
       AND nho.token_revoked_at IS NULL
       AND nho.status IN ('NOTIFIED', 'ACCEPTED')
       AND nhr.status IN ('SEARCHING', 'ACCEPTED')
       AND ee.status NOT IN ('CANCELLED', 'RESOLVED', 'CONFIRMATION_PENDING')
       AND nhr.expires_at > NOW()
     ORDER BY nho.created_at DESC
     LIMIT 10`,
    [helperUserId]
  );

  const results: NearbyHelpOfferHelperViewDTO[] = [];

  for (const row of offersRes.rows) {
    const isAccepted = row.offer_status === 'ACCEPTED' && row.request_status === 'ACCEPTED';
    const allowCoords =
      isAccepted &&
      Boolean(row.share_precise_location_after_accept) &&
      row.location_sharing_state !== 'STOPPED';

    const coordLat = allowCoords ? (row.location_lat ?? row.request_lat) : null;
    const coordLng = allowCoords ? (row.location_lng ?? row.request_lng) : null;
    const coordAcc = allowCoords
      ? (row.location_accuracy_meters ?? row.request_accuracy_meters ?? null)
      : null;

    if (isAccepted && allowCoords && coordLat !== null) {
      await pool.query(
        `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
         VALUES ($1, $2, 'LOCATION_ACCESSED', 'Accepted helper fetched live assistance view')`,
        [row.request_id, helperUserId]
      );
    } else if (!isAccepted) {
      await pool.query(
        `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
         VALUES ($1, $2, 'VIEWED_ALERT', 'Helper viewed redacted distance-only alert')`,
        [row.request_id, helperUserId]
      );
    }

    let messages: NearbyHelpMessageDTO[] = [];
    if (isAccepted) {
      const msgRes = await pool.query<{
        id: string;
        sender_role: 'OWNER' | 'HELPER';
        full_name: string;
        message: string;
        created_at: Date;
      }>(
        `SELECT m.id, m.sender_role, u.full_name, m.message, m.created_at
         FROM nearby_help_messages m
         JOIN users u ON u.id = m.sender_user_id
         WHERE m.request_id = $1
         ORDER BY m.created_at ASC
         LIMIT 50`,
        [row.request_id]
      );
      messages = msgRes.rows.map((m) => ({
        id: m.id,
        senderRole: m.sender_role,
        senderLabel: firstNameOnly(m.full_name),
        message: m.message,
        createdAt: new Date(m.created_at).toISOString(),
      }));
    }

    results.push({
      offerId: row.offer_id,
      requestId: row.request_id,
      status: row.offer_status,
      requestStatus: row.request_status,
      distanceMeters: row.distance_meters,
      approximateAreaLabel: row.approximate_area_label,
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
      acceptedAt: row.responded_at ? new Date(row.responded_at).toISOString() : null,
      ownerDisplayName: isAccepted && row.share_owner_name ? firstNameOnly(row.owner_name) : null,
      ownerPhone: isAccepted && row.share_owner_phone ? (row.owner_phone ?? null) : null,
      preciseLocation:
        allowCoords && coordLat !== null && coordLng !== null
          ? {
              lat: coordLat,
              lng: coordLng,
              accuracyMeters: coordAcc,
              updatedAt: new Date(row.location_updated_at || row.created_at).toISOString(),
            }
          : null,
      messages,
    });
  }

  return results;
};

export const respondToNearbyHelpOffer = async (
  helperUserId: string,
  offerId: string,
  decision: 'ACCEPT' | 'DECLINE',
  helperNote?: string,
  recordActivityFn: typeof recordUserActivity = recordUserActivity
): Promise<
  | {
      success: true;
      decision: 'ACCEPT' | 'DECLINE';
      requestId: string;
      eventId: string;
      ownerUserId: string;
      helperFirstName: string;
    }
  | { success: false; statusCode: number; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, true);
    if (!caps.hasNearbyHelpTables) {
      await client.query('ROLLBACK');
      return { success: false, statusCode: 503, error: 'Migration 017 is required.' };
    }

    const helperRes = await client.query<{
      opted_in: boolean;
      verification_status: HelperVerificationStatus;
      full_name: string;
    }>(
      `SELECT nhp.opted_in, nhp.verification_status, u.full_name
       FROM nearby_helper_profiles nhp
       JOIN users u ON u.id = nhp.user_id
       WHERE nhp.user_id = $1 AND u.is_verified = TRUE
       LIMIT 1`,
      [helperUserId]
    );
    const helper = helperRes.rows[0];
    if (
      !helper ||
      !helper.opted_in ||
      normalizeHelperVerificationStatus(helper.verification_status) !== 'APPROVED'
    ) {
      await client.query('ROLLBACK');
      return {
        success: false,
        statusCode: 403,
        error: 'Only opted-in, approved nearby helpers may respond to assistance requests.',
      };
    }

    const offerRes = await client.query<{
      offer_id: string;
      request_id: string;
      offer_status: NearbyHelpOfferStatus;
      token_revoked_at: Date | null;
      event_id: string;
      owner_user_id: string;
      request_status: NearbyHelpRequestStatus;
      expires_at: Date;
      event_status: string;
    }>(
      `SELECT nho.id AS offer_id, nho.request_id, nho.status AS offer_status,
              nho.token_revoked_at,
              nhr.event_id, nhr.owner_user_id, nhr.status AS request_status, nhr.expires_at,
              ee.status AS event_status
       FROM nearby_help_offers nho
       JOIN nearby_help_requests nhr ON nhr.id = nho.request_id
       JOIN emergency_events ee ON ee.id = nhr.event_id
       WHERE nho.id = $1 AND nho.helper_user_id = $2
       FOR UPDATE OF nho`,
      [offerId, helperUserId]
    );

    if (offerRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, statusCode: 404, error: 'Nearby help request offer not found.' };
    }

    const offer = offerRes.rows[0];
    // Lock parent request
    await client.query(`SELECT id FROM nearby_help_requests WHERE id = $1 FOR UPDATE`, [
      offer.request_id,
    ]);

    if (
      offer.token_revoked_at ||
      offer.offer_status === 'REVOKED' ||
      offer.offer_status === 'EXPIRED' ||
      new Date() > new Date(offer.expires_at) ||
      offer.event_status === 'RESOLVED' ||
      offer.event_status === 'CANCELLED'
    ) {
      await client.query('ROLLBACK');
      return {
        success: false,
        statusCode: 410,
        error: 'This nearby assistance request has already expired, cancelled, or closed.',
      };
    }

    if (decision === 'DECLINE') {
      if (offer.offer_status !== 'NOTIFIED') {
        await client.query('ROLLBACK');
        return {
          success: false,
          statusCode: 409,
          error: 'This offer has already been responded to.',
        };
      }
      await client.query(
        `UPDATE nearby_help_offers
         SET status = 'DECLINED',
             helper_note = $1,
             token_revoked_at = COALESCE(token_revoked_at, NOW()),
             responded_at = NOW(),
             updated_at = NOW()
         WHERE id = $2`,
        [helperNote ? helperNote.trim().slice(0, 300) : null, offer.offer_id]
      );
      await client.query(
        `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
         VALUES ($1, $2, 'DECLINED', 'Helper declined offer')`,
        [offer.request_id, helperUserId]
      );
      await client.query('COMMIT');
      return {
        success: true,
        decision: 'DECLINE',
        requestId: offer.request_id,
        eventId: offer.event_id,
        ownerUserId: offer.owner_user_id,
        helperFirstName: firstNameOnly(helper.full_name),
      };
    }

    if (offer.request_status !== 'SEARCHING') {
      await client.query('ROLLBACK');
      return {
        success: false,
        statusCode: 409,
        error: 'Another verified helper has already accepted this assistance request.',
      };
    }

    await client.query(
      `UPDATE nearby_help_requests
       SET status = 'ACCEPTED',
           accepted_helper_user_id = $1,
           accepted_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [helperUserId, offer.request_id]
    );

    await client.query(
      `UPDATE nearby_help_offers
       SET status = 'ACCEPTED',
           helper_note = $1,
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [helperNote ? helperNote.trim().slice(0, 300) : null, offer.offer_id]
    );

    // Immediately revoke all competing helper offers/tokens on the same request
    await client.query(
      `UPDATE nearby_help_offers
       SET status = 'REVOKED',
           token_revoked_at = NOW(),
           updated_at = NOW()
       WHERE request_id = $1 AND id <> $2 AND status = 'NOTIFIED'`,
      [offer.request_id, offer.offer_id]
    );

    await client.query(
      `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
       VALUES ($1, $2, 'ACCEPTED', 'Verified helper accepted nearby assistance request')`,
      [offer.request_id, helperUserId]
    );

    await client.query('COMMIT');

    const helperFirstName = firstNameOnly(helper.full_name);
    await recordActivityFn({
      userId: offer.owner_user_id,
      category: 'EMERGENCY',
      title: `Nearby verified helper ${helperFirstName} accepted your help request`,
      detail: `SOS event ${offer.event_id.slice(0, 8)}`,
    });

    return {
      success: true,
      decision: 'ACCEPT',
      requestId: offer.request_id,
      eventId: offer.event_id,
      ownerUserId: offer.owner_user_id,
      helperFirstName,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const postNearbyHelpMessage = async (
  actorUserId: string,
  requestId: string,
  rawMessage: string
): Promise<
  | {
      success: true;
      message: NearbyHelpMessageDTO;
      recipientUserId: string;
      eventId: string;
    }
  | { success: false; statusCode: number; error: string }
> => {
  const cleanMsg = rawMessage.trim();
  if (!cleanMsg || cleanMsg.length > 500) {
    return { success: false, statusCode: 400, error: 'Message must be 1 to 500 characters.' };
  }

  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) {
    return { success: false, statusCode: 503, error: 'Migration 017 is required.' };
  }

  const reqRes = await pool.query<{
    id: string;
    event_id: string;
    owner_user_id: string;
    accepted_helper_user_id: string | null;
    status: NearbyHelpRequestStatus;
    expires_at: Date;
  }>(
    `SELECT id, event_id, owner_user_id, accepted_helper_user_id, status, expires_at
     FROM nearby_help_requests WHERE id = $1 LIMIT 1`,
    [requestId]
  );

  if (reqRes.rows.length === 0) {
    return { success: false, statusCode: 404, error: 'Nearby help request not found.' };
  }

  const row = reqRes.rows[0];
  if (row.status !== 'ACCEPTED' || new Date() > new Date(row.expires_at)) {
    return {
      success: false,
      statusCode: 400,
      error: 'Messaging is active only while a helper has accepted and the request is open.',
    };
  }

  const isOwner = row.owner_user_id === actorUserId;
  const isAcceptedHelper = row.accepted_helper_user_id === actorUserId;
  if (!isOwner && !isAcceptedHelper) {
    return { success: false, statusCode: 403, error: 'Unauthorized coordination access.' };
  }

  const role = isOwner ? 'OWNER' : 'HELPER';
  const senderRes = await pool.query<{ full_name: string }>(
    `SELECT full_name FROM users WHERE id = $1 LIMIT 1`,
    [actorUserId]
  );
  const senderLabel = firstNameOnly(senderRes.rows[0]?.full_name || role);

  const ins = await pool.query<{ id: string; created_at: Date }>(
    `INSERT INTO nearby_help_messages (request_id, sender_user_id, sender_role, message)
     VALUES ($1, $2, $3, $4)
     RETURNING id, created_at`,
    [requestId, actorUserId, role, cleanMsg]
  );

  await pool.query(
    `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
     VALUES ($1, $2, 'MESSAGE_SENT', $3)`,
    [requestId, actorUserId, `Message sent by ${role}`]
  );

  return {
    success: true,
    message: {
      id: ins.rows[0].id,
      senderRole: role,
      senderLabel,
      message: cleanMsg,
      createdAt: new Date(ins.rows[0].created_at).toISOString(),
    },
    recipientUserId: isOwner ? row.accepted_helper_user_id! : row.owner_user_id,
    eventId: row.event_id,
  };
};

export const cancelNearbyHelpRequestByOwner = async (
  ownerUserId: string,
  requestId: string
): Promise<
  | { success: true; eventId: string; helperUserIdsToNotify: string[] }
  | { success: false; statusCode: number; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const caps = await getEmergencySchemaCapabilities(client, true);
    if (!caps.hasNearbyHelpTables) {
      await client.query('ROLLBACK');
      return { success: false, statusCode: 503, error: 'Migration 017 is required.' };
    }

    const reqRes = await client.query<{ id: string; event_id: string; status: string }>(
      `SELECT id, event_id, status
       FROM nearby_help_requests
       WHERE id = $1 AND owner_user_id = $2
       FOR UPDATE`,
      [requestId, ownerUserId]
    );
    if (reqRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, statusCode: 404, error: 'Nearby help request not found.' };
    }

    await client.query(
      `UPDATE nearby_help_requests
       SET status = 'CANCELLED', cancelled_at = COALESCE(cancelled_at, NOW()), updated_at = NOW()
       WHERE id = $1`,
      [requestId]
    );

    const revokedOffers = await client.query<{ helper_user_id: string }>(
      `UPDATE nearby_help_offers
       SET status = CASE WHEN status IN ('NOTIFIED', 'ACCEPTED') THEN 'REVOKED' ELSE status END,
           token_revoked_at = COALESCE(token_revoked_at, NOW()),
           updated_at = NOW()
       WHERE request_id = $1 AND token_revoked_at IS NULL
       RETURNING helper_user_id`,
      [requestId]
    );

    await client.query(
      `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
       VALUES ($1, $2, 'CANCELLED', 'Owner cancelled nearby help request and revoked all tokens')`,
      [requestId, ownerUserId]
    );

    await client.query('COMMIT');
    return {
      success: true,
      eventId: reqRes.rows[0].event_id,
      helperUserIdsToNotify: revokedOffers.rows.map((r) => r.helper_user_id),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const updateHelperOfferPushStatus = async (
  offerId: string,
  status: HelperPushDeliveryStatus,
  lastError?: string | null
): Promise<void> => {
  try {
    await pool.query(
      `UPDATE nearby_help_offers
       SET push_delivery_status = $1,
           push_last_error = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [status, lastError ? lastError.slice(0, 300) : null, offerId]
    );
  } catch {
    // Graceful no-op if offer push columns are not present yet
  }
};

export const expireStaleNearbyHelpRequests = async (): Promise<number> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasNearbyHelpTables) return 0;

  const expired = await pool.query<{ id: string }>(
    `UPDATE nearby_help_requests nhr
     SET status = CASE
           WHEN ee.status = 'RESOLVED' THEN 'RESOLVED'
           WHEN ee.status = 'CANCELLED' THEN 'CANCELLED'
           ELSE 'EXPIRED'
         END,
         updated_at = NOW()
     FROM emergency_events ee
     WHERE ee.id = nhr.event_id
       AND nhr.status IN ('SEARCHING', 'ACCEPTED')
       AND (
         nhr.expires_at <= NOW()
         OR ee.status IN ('RESOLVED', 'CANCELLED')
       )
     RETURNING nhr.id`
  );

  if (expired.rows.length > 0) {
    const ids = expired.rows.map((r) => r.id);
    await pool.query(
      `UPDATE nearby_help_offers
       SET status = CASE WHEN status = 'NOTIFIED' THEN 'EXPIRED' ELSE status END,
           token_revoked_at = COALESCE(token_revoked_at, NOW()),
           updated_at = NOW()
       WHERE request_id = ANY($1::uuid[]) AND token_revoked_at IS NULL`,
      [ids]
    );
    await pool.query(
      `INSERT INTO nearby_help_audit_logs (request_id, actor_user_id, action, detail)
       SELECT id, NULL, 'EXPIRED', 'Time-limited nearby help request expired automatically.'
       FROM nearby_help_requests
       WHERE id = ANY($1::uuid[])`,
      [ids]
    );
  }

  return expired.rows.length;
};
