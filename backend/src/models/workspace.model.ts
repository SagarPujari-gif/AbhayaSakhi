import { pool } from '../config/database';
import { getSmsProviderStatus } from '../services/sms.service';

// -----------------------------------------------------------------
// DTO Types
// -----------------------------------------------------------------

export type ContactVerificationStatus = 'UNVERIFIED' | 'PENDING' | 'VERIFIED';
export type PhoneVerificationStatus = 'PENDING_SMS_PROVIDER' | 'UNVERIFIED' | 'VERIFIED';
export type InvitationStatus =
  | 'NOT_SENT'
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'REVOKED';
export type JourneyStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'PAUSED'
  | 'OVERDUE_WARNING'
  | 'ESCALATED'
  | 'COMPLETED'
  | 'CANCELLED';
export type ActivityCategory =
  | 'ACCOUNT'
  | 'JOURNEY'
  | 'EMERGENCY'
  | 'PRIVACY'
  | 'CONTACT'
  | 'REPORT';

export interface PrivacySettingsDTO {
  locationPermissionGranted: boolean;
  shareJourneyWithContacts: boolean;
  updatedAt: string;
}

export interface TrustedContactDTO {
  id: string;
  contactName: string;
  email: string | null;
  phoneNumber: string;
  relationship: string | null;
  verificationStatus: ContactVerificationStatus;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  phoneVerified: boolean;
  phoneVerificationStatus: PhoneVerificationStatus;
  phoneVerifiedAt: string | null;
  smsConsent: boolean;
  smsConsentAt: string | null;
  invitationStatus: InvitationStatus;
  consentRespondedAt: string | null;
  canViewJourney: boolean;
  canReceiveSos: boolean;
  canViewLocation: boolean;
  isActiveTrusted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface JourneyDTO {
  id: string;
  originLabel: string | null;
  destinationLabel: string;
  status: JourneyStatus;
  intervalMinutes: number;
  startedAt: string;
  estimatedArrivalAt: string;
  nextCheckInAt: string;
  lastCheckInAt: string | null;
  endedAt: string | null;
}

export interface ActivityLogDTO {
  id: string;
  category: ActivityCategory;
  title: string;
  detail: string | null;
  createdAt: string;
}

// -----------------------------------------------------------------
// Row Mappers
// -----------------------------------------------------------------

interface PrivacyRow {
  user_id: string;
  location_permission_granted: boolean;
  share_journey_with_contacts: boolean;
  updated_at: Date;
}

interface TrustedContactRow {
  id: string;
  user_id: string;
  contact_name: string;
  email: string | null;
  phone_number: string;
  relationship: string | null;
  verification_status: ContactVerificationStatus;
  email_verified: boolean;
  email_verified_at: Date | null;
  phone_verified: boolean;
  phone_verification_status: PhoneVerificationStatus;
  phone_verified_at: Date | null;
  sms_consent: boolean;
  sms_consent_at: Date | null;
  invitation_status: InvitationStatus;
  consent_responded_at: Date | null;
  can_view_journey: boolean;
  can_receive_sos: boolean;
  can_view_location: boolean;
  created_at: Date;
  updated_at: Date;
}

interface JourneyRow {
  id: string;
  user_id: string;
  origin_label: string | null;
  destination_label: string;
  status: JourneyStatus;
  interval_minutes: number;
  started_at: Date;
  estimated_arrival_at: Date;
  next_check_in_at: Date;
  last_check_in_at: Date | null;
  ended_at: Date | null;
}

interface ActivityLogRow {
  id: string;
  user_id: string;
  category: ActivityCategory;
  title: string;
  detail: string | null;
  created_at: Date;
}

const TRUSTED_CONTACT_COLUMNS = `
  id, user_id, contact_name, email, phone_number, relationship,
  verification_status, email_verified, email_verified_at,
  phone_verified, phone_verification_status, phone_verified_at, sms_consent, sms_consent_at,
  invitation_status, consent_responded_at,
  can_view_journey, can_receive_sos, can_view_location,
  created_at, updated_at
`;

const mapPrivacyRow = (row: PrivacyRow): PrivacySettingsDTO => ({
  locationPermissionGranted: Boolean(row.location_permission_granted),
  shareJourneyWithContacts: Boolean(row.share_journey_with_contacts),
  updatedAt: new Date(row.updated_at).toISOString(),
});

const mapContactRow = (row: TrustedContactRow): TrustedContactDTO => {
  const emailVerified = Boolean(row.email_verified);
  const invitationStatus = row.invitation_status ?? 'NOT_SENT';
  return {
    id: row.id,
    contactName: row.contact_name,
    email: row.email ?? null,
    phoneNumber: row.phone_number,
    relationship: row.relationship ?? null,
    verificationStatus: row.verification_status,
    emailVerified,
    emailVerifiedAt: row.email_verified_at ? new Date(row.email_verified_at).toISOString() : null,
    phoneVerified: Boolean(row.phone_verified),
    phoneVerificationStatus: row.phone_verification_status ?? 'PENDING_SMS_PROVIDER',
    phoneVerifiedAt: row.phone_verified_at ? new Date(row.phone_verified_at).toISOString() : null,
    smsConsent: Boolean(row.sms_consent),
    smsConsentAt: row.sms_consent_at ? new Date(row.sms_consent_at).toISOString() : null,
    invitationStatus,
    consentRespondedAt: row.consent_responded_at
      ? new Date(row.consent_responded_at).toISOString()
      : null,
    canViewJourney: Boolean(row.can_view_journey),
    canReceiveSos: Boolean(row.can_receive_sos),
    canViewLocation: Boolean(row.can_view_location),
    isActiveTrusted: emailVerified && invitationStatus === 'ACCEPTED',
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
};

const mapJourneyRow = (row: JourneyRow): JourneyDTO => ({
  id: row.id,
  originLabel: row.origin_label ?? null,
  destinationLabel: row.destination_label,
  status: row.status,
  intervalMinutes: row.interval_minutes,
  startedAt: new Date(row.started_at).toISOString(),
  estimatedArrivalAt: new Date(row.estimated_arrival_at).toISOString(),
  nextCheckInAt: new Date(row.next_check_in_at).toISOString(),
  lastCheckInAt: row.last_check_in_at ? new Date(row.last_check_in_at).toISOString() : null,
  endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
});

const mapActivityRow = (row: ActivityLogRow): ActivityLogDTO => ({
  id: row.id,
  category: row.category,
  title: row.title,
  detail: row.detail ?? null,
  createdAt: new Date(row.created_at).toISOString(),
});

// -----------------------------------------------------------------
// Activity Logs
// -----------------------------------------------------------------

export const recordUserActivity = async (params: {
  userId: string;
  category: ActivityCategory;
  title: string;
  detail?: string | null;
}): Promise<ActivityLogDTO> => {
  const result = await pool.query<ActivityLogRow>(
    `INSERT INTO user_activity_logs (user_id, category, title, detail)
     VALUES ($1, $2, $3, $4)
     RETURNING id, user_id, category, title, detail, created_at`,
    [params.userId, params.category, params.title.trim(), params.detail ?? null]
  );
  return mapActivityRow(result.rows[0]);
};

export const getUserActivityLogs = async (
  userId: string,
  limit = 20
): Promise<ActivityLogDTO[]> => {
  const boundedLimit = Math.min(Math.max(limit, 1), 50);
  const result = await pool.query<ActivityLogRow>(
    `SELECT id, user_id, category, title, detail, created_at
     FROM user_activity_logs
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [userId, boundedLimit]
  );
  return result.rows.map(mapActivityRow);
};

// -----------------------------------------------------------------
// Privacy Settings
// -----------------------------------------------------------------

export const getOrCreatePrivacySettings = async (
  userId: string
): Promise<PrivacySettingsDTO> => {
  await pool.query(
    `INSERT INTO user_privacy_settings (user_id)
     VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId]
  );

  const result = await pool.query<PrivacyRow>(
    `SELECT user_id, location_permission_granted, share_journey_with_contacts, updated_at
     FROM user_privacy_settings
     WHERE user_id = $1`,
    [userId]
  );

  return mapPrivacyRow(result.rows[0]);
};

export const updatePrivacySettings = async (
  userId: string,
  fields: {
    locationPermissionGranted?: boolean;
    shareJourneyWithContacts?: boolean;
  }
): Promise<PrivacySettingsDTO> => {
  const current = await getOrCreatePrivacySettings(userId);
  const nextLocation =
    fields.locationPermissionGranted !== undefined
      ? fields.locationPermissionGranted
      : current.locationPermissionGranted;
  const nextShare =
    fields.shareJourneyWithContacts !== undefined
      ? fields.shareJourneyWithContacts
      : current.shareJourneyWithContacts;

  const result = await pool.query<PrivacyRow>(
    `UPDATE user_privacy_settings
     SET location_permission_granted = $1,
         share_journey_with_contacts = $2,
         updated_at = NOW()
     WHERE user_id = $3
     RETURNING user_id, location_permission_granted, share_journey_with_contacts, updated_at`,
    [nextLocation, nextShare, userId]
  );

  return mapPrivacyRow(result.rows[0]);
};

// -----------------------------------------------------------------
// Trusted Contacts (Strictly scoped by userId)
// -----------------------------------------------------------------

const MAX_TRUSTED_CONTACTS = 10;

export const listTrustedContacts = async (userId: string): Promise<TrustedContactDTO[]> => {
  const result = await pool.query<TrustedContactRow>(
    `SELECT ${TRUSTED_CONTACT_COLUMNS}
     FROM trusted_contacts
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );
  return result.rows.map(mapContactRow);
};

export const getTrustedContactById = async (
  userId: string,
  contactId: string
): Promise<TrustedContactDTO | null> => {
  const result = await pool.query<TrustedContactRow>(
    `SELECT ${TRUSTED_CONTACT_COLUMNS}
     FROM trusted_contacts
     WHERE id = $1 AND user_id = $2`,
    [contactId, userId]
  );
  return result.rows[0] ? mapContactRow(result.rows[0]) : null;
};

export const createTrustedContact = async (
  userId: string,
  params: {
    contactName: string;
    email: string;
    phoneNumber: string;
    relationship?: string | null;
    canViewJourney?: boolean;
    canReceiveSos?: boolean;
    canViewLocation?: boolean;
  }
): Promise<
  | { success: true; contact: TrustedContactDTO }
  | { success: false; code: 'LIMIT_REACHED' | 'DUPLICATE_CONTACT'; error: string }
> => {
  const normalizedEmail = params.email.toLowerCase().trim();
  const normalizedPhone = params.phoneNumber.trim();

  const countRes = await pool.query<{ count: string }>(
    `SELECT count(*) FROM trusted_contacts WHERE user_id = $1`,
    [userId]
  );
  if (parseInt(countRes.rows[0]?.count ?? '0', 10) >= MAX_TRUSTED_CONTACTS) {
    return {
      success: false,
      code: 'LIMIT_REACHED',
      error: `You can store up to ${MAX_TRUSTED_CONTACTS} trusted contacts.`,
    };
  }

  const dupRes = await pool.query<{ id: string }>(
    `SELECT id FROM trusted_contacts
     WHERE user_id = $1 AND (LOWER(email) = $2 OR phone_number = $3)
     LIMIT 1`,
    [userId, normalizedEmail, normalizedPhone]
  );
  if (dupRes.rows.length > 0) {
    return {
      success: false,
      code: 'DUPLICATE_CONTACT',
      error: 'A trusted contact with this email address or phone number already exists.',
    };
  }

  const initialPhoneStatus: PhoneVerificationStatus = getSmsProviderStatus('OTP').configured
    ? 'UNVERIFIED'
    : 'PENDING_SMS_PROVIDER';

  const result = await pool.query<TrustedContactRow>(
    `INSERT INTO trusted_contacts (
       user_id, contact_name, email, phone_number, relationship,
       verification_status, email_verified, phone_verified,
       phone_verification_status, sms_consent, invitation_status,
       can_view_journey, can_receive_sos, can_view_location
     )
     VALUES (
       $1, $2, $3, $4, $5,
       'UNVERIFIED', FALSE, FALSE,
       $6, FALSE, 'NOT_SENT',
       $7, $8, $9
     )
     RETURNING ${TRUSTED_CONTACT_COLUMNS}`,
    [
      userId,
      params.contactName.trim(),
      normalizedEmail,
      normalizedPhone,
      params.relationship ? params.relationship.trim() : null,
      initialPhoneStatus,
      params.canViewJourney ?? true,
      params.canReceiveSos ?? true,
      params.canViewLocation ?? false,
    ]
  );

  return { success: true, contact: mapContactRow(result.rows[0]) };
};

export const updateTrustedContact = async (
  userId: string,
  contactId: string,
  fields: {
    contactName?: string;
    email?: string;
    phoneNumber?: string;
    relationship?: string | null;
    canViewJourney?: boolean;
    canReceiveSos?: boolean;
    canViewLocation?: boolean;
  }
): Promise<
  | { success: true; contact: TrustedContactDTO; emailReset: boolean }
  | { success: false; code: 'NOT_FOUND' | 'DUPLICATE_CONTACT'; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingRes = await client.query<TrustedContactRow>(
      `SELECT ${TRUSTED_CONTACT_COLUMNS}
       FROM trusted_contacts
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [contactId, userId]
    );

    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { success: false, code: 'NOT_FOUND', error: 'Trusted contact not found' };
    }

    const row = existingRes.rows[0];
    const nextName = fields.contactName !== undefined ? fields.contactName.trim() : row.contact_name;
    const nextEmail =
      fields.email !== undefined ? fields.email.toLowerCase().trim() : row.email;
    const nextPhone =
      fields.phoneNumber !== undefined ? fields.phoneNumber.trim() : row.phone_number;
    const nextRel =
      fields.relationship !== undefined
        ? fields.relationship
          ? fields.relationship.trim()
          : null
        : row.relationship;

    if (nextEmail || nextPhone) {
      const dupCheck = await client.query<{ id: string }>(
        `SELECT id FROM trusted_contacts
         WHERE user_id = $1 AND id <> $2
           AND ((LOWER(email) = $3 AND $3 IS NOT NULL) OR phone_number = $4)
         LIMIT 1`,
        [userId, contactId, nextEmail, nextPhone]
      );
      if (dupCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        return {
          success: false,
          code: 'DUPLICATE_CONTACT',
          error: 'Another trusted contact already uses this email address or phone number.',
        };
      }
    }

    const emailChanged =
      fields.email !== undefined && (row.email ?? '').toLowerCase() !== (nextEmail ?? '');
    const phoneChanged =
      fields.phoneNumber !== undefined && row.phone_number !== nextPhone;

    const nextEmailVerified = emailChanged ? false : row.email_verified;
    const nextEmailVerifiedAt = emailChanged ? null : row.email_verified_at;
    const nextVerifStatus = emailChanged ? 'UNVERIFIED' : row.verification_status;
    const nextInvStatus = emailChanged ? 'NOT_SENT' : row.invitation_status;
    const nextConsentAt = emailChanged ? null : row.consent_responded_at;
    const nextPhoneVerified = phoneChanged ? false : row.phone_verified;
    const nextPhoneVerifiedAt = phoneChanged ? null : row.phone_verified_at;
    const nextSmsConsent = phoneChanged ? false : row.sms_consent;
    const nextSmsConsentAt = phoneChanged ? null : row.sms_consent_at;
    const nextPhoneStatus: PhoneVerificationStatus = phoneChanged
      ? getSmsProviderStatus('OTP').configured
        ? 'UNVERIFIED'
        : 'PENDING_SMS_PROVIDER'
      : row.phone_verification_status;

    if (phoneChanged) {
      await client.query(
        `UPDATE phone_otp_verifications SET consumed_at = NOW()
         WHERE target_type = 'TRUSTED_CONTACT' AND target_id = $1 AND consumed_at IS NULL`,
        [contactId]
      );
    }

    if (emailChanged) {
      await client.query(
        `UPDATE contact_email_verifications SET consumed_at = NOW()
         WHERE contact_id = $1 AND consumed_at IS NULL`,
        [contactId]
      );
      await client.query(
        `UPDATE contact_invitations SET responded_at = NOW()
         WHERE contact_id = $1 AND responded_at IS NULL`,
        [contactId]
      );
    }

    const updated = await client.query<TrustedContactRow>(
      `UPDATE trusted_contacts
       SET contact_name = $1,
           email = $2,
           phone_number = $3,
           relationship = $4,
           email_verified = $5,
           email_verified_at = $6,
           verification_status = $7,
           invitation_status = $8,
           consent_responded_at = $9,
           phone_verified = $10,
           phone_verification_status = $11,
           phone_verified_at = $12,
           sms_consent = $13,
           sms_consent_at = $14,
           can_view_journey = $15,
           can_receive_sos = $16,
           can_view_location = $17,
           updated_at = NOW()
       WHERE id = $18 AND user_id = $19
       RETURNING ${TRUSTED_CONTACT_COLUMNS}`,
      [
        nextName,
        nextEmail,
        nextPhone,
        nextRel,
        nextEmailVerified,
        nextEmailVerifiedAt,
        nextVerifStatus,
        nextInvStatus,
        nextConsentAt,
        nextPhoneVerified,
        nextPhoneStatus,
        nextPhoneVerifiedAt,
        nextSmsConsent,
        nextSmsConsentAt,
        fields.canViewJourney !== undefined ? fields.canViewJourney : row.can_view_journey,
        fields.canReceiveSos !== undefined ? fields.canReceiveSos : row.can_receive_sos,
        fields.canViewLocation !== undefined ? fields.canViewLocation : row.can_view_location,
        contactId,
        userId,
      ]
    );

    await client.query('COMMIT');
    return {
      success: true,
      contact: mapContactRow(updated.rows[0]),
      emailReset: emailChanged,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const deleteTrustedContact = async (
  userId: string,
  contactId: string
): Promise<TrustedContactDTO | null> => {
  const result = await pool.query<TrustedContactRow>(
    `DELETE FROM trusted_contacts
     WHERE id = $1 AND user_id = $2
     RETURNING ${TRUSTED_CONTACT_COLUMNS}`,
    [contactId, userId]
  );
  return result.rows[0] ? mapContactRow(result.rows[0]) : null;
};

export const markContactPhoneVerified = async (
  userId: string,
  contactId: string,
  normalizedPhone: string,
  smsConsent = true
): Promise<TrustedContactDTO | null> => {
  const result = await pool.query<TrustedContactRow>(
    `UPDATE trusted_contacts
     SET phone_number = $1,
         phone_verified = TRUE,
         phone_verification_status = 'VERIFIED',
         phone_verified_at = NOW(),
         sms_consent = $2,
         sms_consent_at = CASE WHEN $2 THEN NOW() ELSE sms_consent_at END,
         updated_at = NOW()
     WHERE id = $3 AND user_id = $4
     RETURNING ${TRUSTED_CONTACT_COLUMNS}`,
    [normalizedPhone, smsConsent, contactId, userId]
  );
  return result.rows[0] ? mapContactRow(result.rows[0]) : null;
};

export const setContactSmsConsent = async (
  userId: string,
  contactId: string,
  consent: boolean
): Promise<TrustedContactDTO | null> => {
  const result = await pool.query<TrustedContactRow>(
    `UPDATE trusted_contacts
     SET sms_consent = $1,
         sms_consent_at = CASE WHEN $1 THEN NOW() ELSE NULL END,
         updated_at = NOW()
     WHERE id = $2 AND user_id = $3
     RETURNING ${TRUSTED_CONTACT_COLUMNS}`,
    [consent, contactId, userId]
  );
  return result.rows[0] ? mapContactRow(result.rows[0]) : null;
};

// -----------------------------------------------------------------
// Journeys (Strictly scoped by userId)
// -----------------------------------------------------------------

export const listJourneys = async (
  userId: string,
  limit = 20
): Promise<{ activeJourney: JourneyDTO | null; history: JourneyDTO[] }> => {
  const boundedLimit = Math.min(Math.max(limit, 1), 50);
  const result = await pool.query<JourneyRow>(
    `SELECT id, user_id, origin_label, destination_label, status,
            interval_minutes, started_at, estimated_arrival_at,
            next_check_in_at, last_check_in_at, ended_at
     FROM journeys
     WHERE user_id = $1
     ORDER BY started_at DESC
     LIMIT $2`,
    [userId, boundedLimit]
  );

  const mapped = result.rows.map(mapJourneyRow);
  const activeJourney =
    mapped.find((j) => j.status !== 'COMPLETED' && j.status !== 'CANCELLED') ?? null;
  const history = mapped.filter((j) => j.status === 'COMPLETED' || j.status === 'CANCELLED');
  return { activeJourney, history };
};

export const startJourney = async (
  userId: string,
  params: {
    originLabel?: string | null;
    destinationLabel: string;
    intervalMinutes: number;
    estimatedDurationMinutes: number;
  }
): Promise<
  | { success: true; journey: JourneyDTO }
  | { success: false; code: 'ACTIVE_JOURNEY_EXISTS'; error: string }
> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const activeCheck = await client.query<{ id: string }>(
      `SELECT id FROM journeys WHERE user_id = $1 AND status = 'ACTIVE' LIMIT 1 FOR UPDATE`,
      [userId]
    );
    if (activeCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return {
        success: false,
        code: 'ACTIVE_JOURNEY_EXISTS',
        error: 'You already have an active journey. End or complete it before starting another.',
      };
    }

    const inserted = await client.query<JourneyRow>(
      `INSERT INTO journeys (
         user_id, origin_label, destination_label, status,
         interval_minutes, started_at, estimated_arrival_at, next_check_in_at
       )
       VALUES (
         $1, $2, $3, 'ACTIVE', $4::int, NOW(),
         NOW() + make_interval(mins => $5::int),
         NOW() + make_interval(mins => $4::int)
       )
       RETURNING id, user_id, origin_label, destination_label, status,
                 interval_minutes, started_at, estimated_arrival_at,
                 next_check_in_at, last_check_in_at, ended_at`,
      [
        userId,
        params.originLabel ? params.originLabel.trim() : null,
        params.destinationLabel.trim(),
        params.intervalMinutes,
        params.estimatedDurationMinutes,
      ]
    );

    await client.query('COMMIT');
    return { success: true, journey: mapJourneyRow(inserted.rows[0]) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const checkInJourney = async (
  userId: string,
  journeyId: string
): Promise<JourneyDTO | null> => {
  const result = await pool.query<JourneyRow>(
    `UPDATE journeys
     SET last_check_in_at = NOW(),
         next_check_in_at = NOW() + make_interval(mins => interval_minutes),
         updated_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'
     RETURNING id, user_id, origin_label, destination_label, status,
               interval_minutes, started_at, estimated_arrival_at,
               next_check_in_at, last_check_in_at, ended_at`,
    [journeyId, userId]
  );
  return result.rows[0] ? mapJourneyRow(result.rows[0]) : null;
};

export const endJourney = async (
  userId: string,
  journeyId: string,
  finalStatus: 'COMPLETED' | 'CANCELLED'
): Promise<JourneyDTO | null> => {
  const result = await pool.query<JourneyRow>(
    `UPDATE journeys
     SET status = $1,
         ended_at = NOW(),
         updated_at = NOW()
     WHERE id = $2 AND user_id = $3 AND status = 'ACTIVE'
     RETURNING id, user_id, origin_label, destination_label, status,
               interval_minutes, started_at, estimated_arrival_at,
               next_check_in_at, last_check_in_at, ended_at`,
    [finalStatus, journeyId, userId]
  );
  return result.rows[0] ? mapJourneyRow(result.rows[0]) : null;
};
