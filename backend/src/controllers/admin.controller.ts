import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  getAllUsers,
  findUserById,
  updateUserRole,
  toSafeUser,
  UserRole,
} from '../models/user.model';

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

    res.status(200).json({
      status: 'ok',
      users: users.map(toSafeUser),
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
