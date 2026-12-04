import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  getAllUsers,
  findUserById,
  updateUserRole,
  toSafeUser,
  UserRole,
} from '../models/user.model';
import { getEmergencySchemaCapabilities } from '../models/emergency.model';
import { setHelperVerificationByAdmin } from '../models/nearbyHelpers.model';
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
      }>(
        `SELECT user_id, opted_in, verification_status, availability_status
         FROM nearby_helper_profiles
         WHERE user_id = ANY($1::uuid[])`,
        [users.map((u) => u.id)]
      );
      for (const row of hRes.rows) {
        helperByUserId.set(row.user_id, {
          optedIn: Boolean(row.opted_in),
          verificationStatus: row.verification_status,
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
  verificationStatus: z.enum(['PENDING', 'VERIFIED', 'SUSPENDED']),
});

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

    const profile = await setHelperVerificationByAdmin(
      currentAdminId,
      targetUserId,
      parsed.data.verificationStatus
    );
    if (!profile) {
      res.status(503).json({
        status: 'error',
        error: 'Database Migration 017 is pending before helper verification can be saved.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: `Nearby helper verification updated to ${parsed.data.verificationStatus}.`,
      profile,
    });
  } catch (err) {
    next(err);
  }
};
