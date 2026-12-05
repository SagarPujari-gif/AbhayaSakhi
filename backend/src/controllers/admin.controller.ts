import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  getAllUsers,
  findUserById,
  getUserLoginHistory,
  updateUserRole,
  toSafeUser,
  UserRole,
} from '../models/user.model';
import {
  getAdminActivitySummary,
  getUserActivityHistory,
} from '../models/activity.model';
import { getEmergencySchemaCapabilities } from '../models/emergency.model';
import {
  listAdminHelperApplications,
  normalizeHelperVerificationStatus,
  setHelperVerificationByAdmin,
} from '../models/nearbyHelpers.model';
import { getSmsProviderStatus } from '../services/sms.service';
import { getWebPushStatus } from '../services/webPush.service';
import { env } from '../config/env';
import { pool } from '../config/database';

// -----------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------

const updateRoleSchema = z.object({
  role: z.enum(['USER', 'MODERATOR', 'ADMIN'], {
    required_error: 'Role is required and must be USER, MODERATOR, or ADMIN',
  }),
});

const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
  search: z.string().trim().optional(),
  role: z
    .enum(['USER', 'MODERATOR', 'ADMIN', 'ALL'])
    .optional()
    .transform((val) => (val === 'ALL' || !val ? undefined : val)),
});

// -----------------------------------------------------------------
// GET /api/admin/users
// -----------------------------------------------------------------

export const getAdminUsers = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = listUsersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: 'Invalid query parameters',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }

    const { page, limit, search, role } = parsed.data;
    const offset = (page - 1) * limit;

    const { users, total } = await getAllUsers({ limit, offset, search, role });
    const caps = await getEmergencySchemaCapabilities();
    const helperByUserId = new Map<string, { optedIn: boolean; verificationStatus: string; availabilityStatus: string }>();

    if (caps.hasNearbyHelpTables && users.length > 0) {
      const hRes = await pool.query<{
        user_id: string;
        opted_in: boolean;
        verification_status: string;
        availability_status: string;
        verified_at: Date | null;
        consent_accepted_at: Date | null;
      }>(
        `SELECT user_id, opted_in, verification_status, availability_status, verified_at, consent_accepted_at
         FROM nearby_helper_profiles
         WHERE user_id = ANY($1::uuid[])`,
        [users.map((u) => u.id)]
      );
      for (const row of hRes.rows) {
        helperByUserId.set(row.user_id, {
          optedIn: Boolean(row.opted_in),
          verificationStatus: normalizeHelperVerificationStatus(row.verification_status),
          availabilityStatus: row.availability_status,
        });
      }
    }

    res.status(200).json({
      status: 'ok',
      users: users.map((u) => ({
        ...toSafeUser(u),
        nearbyHelper: helperByUserId.get(u.id) ?? null,
      })),
      total,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// PATCH /api/admin/users/:id/role
// -----------------------------------------------------------------

export const getAdminUserLoginHistory = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      res.status(400).json({ status: 'error', error: 'Invalid user ID format' });
      return;
    }
    const targetUser = await findUserById(id);
    if (!targetUser) {
      res.status(404).json({ status: 'error', error: 'User not found' });
      return;
    }
    const limitParam = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const history = await getUserLoginHistory(id, limitParam);
    res.status(200).json({
      status: 'ok',
      userId: id,
      loginCount: Number(targetUser.login_count ?? 0),
      firstLoginAt: targetUser.first_login_at
        ? new Date(targetUser.first_login_at).toISOString()
        : null,
      lastLoginAt: targetUser.last_login_at
        ? new Date(targetUser.last_login_at).toISOString()
        : null,
      history,
    });
  } catch (err) {
    next(err);
  }
};

export const getAdminActivitySummaryController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const summary = await getAdminActivitySummary();
    res.status(200).json({ status: 'ok', summary });
  } catch (err) {
    next(err);
  }
};

export const getAdminUserActivityHistoryController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      res.status(400).json({ status: 'error', error: 'Invalid user ID format' });
      return;
    }
    const targetUser = await findUserById(id);
    if (!targetUser) {
      res.status(404).json({ status: 'error', error: 'User not found' });
      return;
    }
    const eventType = typeof req.query.eventType === 'string' ? req.query.eventType : 'ALL';
    const platform = typeof req.query.platform === 'string' ? req.query.platform : 'ALL';
    const limitParam = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const events = await getUserActivityHistory(id, { eventType, platform, limit: limitParam });
    res.status(200).json({ status: 'ok', userId: id, events });
  } catch (err) {
    next(err);
  }
};

export const updateUserRoleByAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const targetUserId = req.params.id;
    const currentAdminId = (req as any).userId as string;

    // Validate target user ID is a valid UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetUserId)) {
      res.status(400).json({
        status: 'error',
        error: 'Invalid user ID format. Must be a valid UUID.',
      });
      return;
    }

    const parsed = updateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }

    const { role } = parsed.data;

    // Security Rule: Users cannot modify their own roles (even admins)
    if (targetUserId === currentAdminId) {
      res.status(403).json({
        status: 'error',
        error: 'Administrators cannot modify their own role. Please ask another administrator.',
      });
      return;
    }

    // Verify target user exists
    const targetUser = await findUserById(targetUserId);
    if (!targetUser) {
      res.status(404).json({
        status: 'error',
        error: 'Target user account not found.',
      });
      return;
    }

    const updated = await updateUserRole(targetUserId, role as UserRole);
    if (!updated) {
      res.status(500).json({
        status: 'error',
        error: 'Failed to update user role.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: `User role updated to ${role} successfully.`,
      user: toSafeUser(updated),
    });
  } catch (err) {
    next(err);
  }
};

const helperVerificationSchema = z.object({
  verificationStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'VERIFIED', 'SUSPENDED']),
  reviewNote: z.string().trim().max(300).optional(),
});

const helperQueueQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'APPROVED', 'REJECTED']).default('ALL'),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export const getAdminHelperQueue = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = helperQueueQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ status: 'error', error: 'Invalid helper queue filter parameters.' });
      return;
    }
    const { status, page, limit } = parsed.data;
    const offset = (page - 1) * limit;
    const result = await listAdminHelperApplications({ status, limit, offset });
    res.status(200).json({
      status: 'ok',
      schemaReady: result.schemaReady,
      applications: result.applications,
    });
  } catch (err) {
    next(err);
  }
};

export const getAdminChannelsStatus = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const [smsGeneral, smsOtp, smsSos, push, caps] = await Promise.all([
      Promise.resolve(getSmsProviderStatus('GENERAL')),
      Promise.resolve(getSmsProviderStatus('OTP')),
      Promise.resolve(getSmsProviderStatus('SOS')),
      Promise.resolve(getWebPushStatus()),
      getEmergencySchemaCapabilities(),
    ]);

    res.status(200).json({
      status: 'ok',
      sms: {
        provider: env.SMS_PROVIDER,
        configuredForOtp: smsOtp.configured,
        configuredForSos: smsSos.configured,
        missingFields: Array.from(new Set([...smsOtp.missingFields, ...smsSos.missingFields])),
        webhookSecretConfigured: Boolean(env.MSG91_WEBHOOK_SECRET?.trim()),
        dltRequirements:
          'MSG91 India DLT requires SMS_PROVIDER=msg91, MSG91_AUTH_KEY, registered MSG91_SENDER_ID, DLT-approved MSG91_OTP_TEMPLATE_ID, DLT-approved MSG91_SOS_TEMPLATE_ID, and optional MSG91_WEBHOOK_SECRET in server environment variables.',
        reason: smsGeneral.reason,
      },
      webPush: {
        vapidKeysConfigured: push.configured,
        schemaReady: caps.hasPushSubscriptionsTable && caps.hasRealtimeRecipientColumns,
        activeReady:
          push.configured && caps.hasPushSubscriptionsTable && caps.hasRealtimeRecipientColumns,
        subject: push.subject,
        missingFields: [
          ...(!env.VAPID_PUBLIC_KEY?.trim() ? ['VAPID_PUBLIC_KEY'] : []),
          ...(!env.VAPID_PRIVATE_KEY?.trim() ? ['VAPID_PRIVATE_KEY'] : []),
          ...(!caps.hasPushSubscriptionsTable || !caps.hasRealtimeRecipientColumns
            ? ['Database Migration 016']
            : []),
        ],
        reason: push.reason,
      },
      nearbyHelpers: {
        schemaReady: caps.hasNearbyHelpTables && caps.hasLiveLocationColumns,
        missingFields:
          caps.hasNearbyHelpTables && caps.hasLiveLocationColumns
            ? []
            : ['Database Migration 017'],
      },
      whatsapp: {
        configured: false,
        provider: 'none',
        reason:
          'WhatsApp notifications are disabled. Requires separate approved WhatsApp Business API provider credentials and pre-approved templates.',
      },
    });
  } catch (err) {
    next(err);
  }
};

export const updateHelperVerificationByAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const targetUserId = req.params.id;
    const currentAdminId = (req as any).userId as string;

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(targetUserId)) {
      res.status(400).json({ status: 'error', error: 'Invalid user ID format.' });
      return;
    }

    if (targetUserId === currentAdminId) {
      res.status(403).json({
        status: 'error',
        error: 'You cannot approve or reject your own Nearby Helper application.',
      });
      return;
    }

    const parsed = helperVerificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ status: 'error', error: 'Invalid verification status.' });
      return;
    }

    const targetUser = await findUserById(targetUserId);
    if (!targetUser) {
      res.status(404).json({ status: 'error', error: 'Target user account not found.' });
      return;
    }

    const normalizedNext = normalizeHelperVerificationStatus(parsed.data.verificationStatus);
    const profile = await setHelperVerificationByAdmin(
      currentAdminId,
      targetUserId,
      normalizedNext,
      parsed.data.reviewNote
    );
    if (!profile) {
      res.status(503).json({
        status: 'error',
        error: 'Nearby Verified Helper database schema is not yet ready.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: `Nearby helper verification updated to ${profile.verificationStatus}.`,
      profile,
    });
  } catch (err) {
    next(err);
  }
};
