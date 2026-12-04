import type { Pool } from 'pg';
import { pool } from '../config/database';
import { getEmergencySchemaCapabilities } from './emergency.model';

export class PushSchemaPendingError extends Error {
  readonly code = 'WEB_PUSH_SCHEMA_PENDING';
  readonly statusCode = 503;

  constructor(
    message = 'Browser push storage (Migration 016) is not yet applied on the database.'
  ) {
    super(message);
    this.name = 'PushSchemaPendingError';
  }
}

type QueryablePool = Pick<Pool, 'query'>;

export interface PushSubscriptionRow {
  id: string;
  user_id: string | null;
  contact_email: string | null;
  endpoint: string;
  p256dh_key: string;
  auth_secret: string;
  user_agent: string | null;
  device_label: string | null;
  is_active: boolean;
  last_success_at: Date | null;
  last_failure_at: Date | null;
  last_error: string | null;
  revoked_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface SafePushSubscriptionDTO {
  id: string;
  endpointHost: string;
  deviceLabel: string | null;
  isActive: boolean;
  lastSuccessAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const toSafePushSubscription = (row: PushSubscriptionRow): SafePushSubscriptionDTO => {
  let endpointHost = 'push-service';
  try {
    endpointHost = new URL(row.endpoint).hostname;
  } catch {
    // Keep sanitized fallback label
  }

  return {
    id: row.id,
    endpointHost,
    deviceLabel: row.device_label ?? null,
    isActive: Boolean(row.is_active),
    lastSuccessAt: row.last_success_at ? new Date(row.last_success_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
};

/**
 * Register or transfer a browser push endpoint to a single clearly defined verified owner/recipient.
 * Never retains prior user_id/contact_email via COALESCE on conflict so shared-browser endpoints
 * cannot leak alerts to a previous user.
 */
export const upsertPushSubscription = async (
  params: {
    userId?: string | null;
    contactEmail?: string | null;
    endpoint: string;
    p256dhKey: string;
    authSecret: string;
    userAgent?: string | null;
    deviceLabel?: string | null;
  },
  dbPool: QueryablePool = pool
): Promise<SafePushSubscriptionDTO> => {
  const normalizedEmail = params.contactEmail ? params.contactEmail.trim().toLowerCase() : null;
  const userId = params.userId ?? null;
  if (!userId && !normalizedEmail) {
    throw new Error('Push subscription requires a verified userId or contactEmail.');
  }

  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasPushSubscriptionsTable) {
    throw new PushSchemaPendingError();
  }

  const res = await dbPool.query<PushSubscriptionRow>(
    `INSERT INTO push_subscriptions (
       user_id, contact_email, endpoint, p256dh_key, auth_secret,
       user_agent, device_label, is_active, last_failure_at, last_error, revoked_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NULL, NULL, NULL)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           contact_email = EXCLUDED.contact_email,
           p256dh_key = EXCLUDED.p256dh_key,
           auth_secret = EXCLUDED.auth_secret,
           user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent),
           device_label = EXCLUDED.device_label,
           is_active = TRUE,
           last_failure_at = NULL,
           last_error = NULL,
           revoked_at = NULL,
           updated_at = NOW()
     RETURNING *`,
    [
      userId,
      normalizedEmail,
      params.endpoint.trim(),
      params.p256dhKey.trim(),
      params.authSecret.trim(),
      params.userAgent ? params.userAgent.slice(0, 255) : null,
      params.deviceLabel ? params.deviceLabel.slice(0, 100) : null,
    ]
  );

  return toSafePushSubscription(res.rows[0]);
};

export const revokePushSubscription = async (
  params: {
    endpoint: string;
    userId?: string | null;
    contactEmail?: string | null;
  },
  dbPool: QueryablePool = pool
): Promise<{ revoked: boolean }> => {
  const normalizedEmail = params.contactEmail ? params.contactEmail.trim().toLowerCase() : null;
  const userId = params.userId ?? null;
  if (!userId && !normalizedEmail) {
    return { revoked: false };
  }

  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasPushSubscriptionsTable) {
    return { revoked: false };
  }

  const res = await dbPool.query<{ id: string }>(
    `UPDATE push_subscriptions
     SET is_active = FALSE,
         revoked_at = NOW(),
         updated_at = NOW()
     WHERE endpoint = $1
       AND (
         ($2::uuid IS NOT NULL AND user_id = $2::uuid)
         OR ($3::varchar IS NOT NULL AND LOWER(contact_email) = LOWER($3::varchar))
       )
     RETURNING id`,
    [params.endpoint.trim(), userId, normalizedEmail]
  );

  return { revoked: res.rows.length > 0 };
};

export const listActiveSubscriptionsForOwner = async (
  params: {
    userId?: string | null;
    contactEmail?: string | null;
  },
  dbPool: QueryablePool = pool
): Promise<SafePushSubscriptionDTO[]> => {
  const normalizedEmail = params.contactEmail ? params.contactEmail.trim().toLowerCase() : null;
  const userId = params.userId ?? null;
  if (!userId && !normalizedEmail) return [];

  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasPushSubscriptionsTable) return [];

  const res = await dbPool.query<PushSubscriptionRow>(
    `SELECT *
     FROM push_subscriptions
     WHERE is_active = TRUE
       AND (
         ($1::uuid IS NOT NULL AND user_id = $1::uuid)
         OR ($2::varchar IS NOT NULL AND LOWER(contact_email) = LOWER($2::varchar))
       )
     ORDER BY updated_at DESC`,
    [userId, normalizedEmail]
  );

  return res.rows.map(toSafePushSubscription);
};

/**
 * Look up active push subscriptions currently owned by a verified recipient email.
 * Verifies row-level email match in-memory as well so transferred endpoints can never leak.
 */
export const getActivePushSubscriptionsForRecipientEmail = async (
  email: string,
  dbPool: QueryablePool = pool
): Promise<PushSubscriptionRow[]> => {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return [];

  const caps = await getEmergencySchemaCapabilities(dbPool);
  if (!caps.hasPushSubscriptionsTable) return [];

  const res = await dbPool.query<PushSubscriptionRow & { owner_verified_email?: string | null }>(
    `SELECT DISTINCT ps.*, u.email AS owner_verified_email
     FROM push_subscriptions ps
     LEFT JOIN users u ON u.id = ps.user_id AND u.is_verified = TRUE
     WHERE ps.is_active = TRUE
       AND ps.revoked_at IS NULL
       AND (
         (ps.user_id IS NULL AND LOWER(ps.contact_email) = $1)
         OR (u.id IS NOT NULL AND LOWER(u.email) = $1)
       )
     ORDER BY ps.updated_at DESC`,
    [normalizedEmail]
  );

  return res.rows.filter((row) => {
    const boundEmail = (row.owner_verified_email || row.contact_email || '').trim().toLowerCase();
    return Boolean(row.is_active) && !row.revoked_at && boundEmail === normalizedEmail;
  });
};

export const markPushSubscriptionSuccess = async (endpoint: string): Promise<void> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasPushSubscriptionsTable) return;
  await pool.query(
    `UPDATE push_subscriptions
     SET last_success_at = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE endpoint = $1`,
    [endpoint]
  );
};

export const markPushSubscriptionFailure = async (params: {
  endpoint: string;
  statusCode?: number;
  errorMessage: string;
}): Promise<{ deactivated: boolean }> => {
  const caps = await getEmergencySchemaCapabilities();
  if (!caps.hasPushSubscriptionsTable) return { deactivated: false };
  const isGone = params.statusCode === 404 || params.statusCode === 410;
  await pool.query(
    `UPDATE push_subscriptions
     SET is_active = CASE WHEN $2::boolean THEN FALSE ELSE is_active END,
         revoked_at = CASE WHEN $2::boolean THEN COALESCE(revoked_at, NOW()) ELSE revoked_at END,
         last_failure_at = NOW(),
         last_error = $3,
         updated_at = NOW()
     WHERE endpoint = $1`,
    [params.endpoint, isGone, params.errorMessage.slice(0, 300)]
  );
  return { deactivated: isGone };
};
